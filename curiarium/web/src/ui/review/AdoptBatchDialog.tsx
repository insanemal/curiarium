import {
  useEffect,
  useId,
  useRef,
  useState,
  type MutableRefObject,
  type ReactElement,
} from "react";

// The types come from the domain module, not the `../../lib/api` barrel: several
// suites replace that barrel with a fixed object, so a named import from it
// would throw "No export is defined on the mock" (`useAdoptionQueue` sets the
// same precedent).
import type { Operation, OperationPlan, OperationReview } from "../../lib/api/operations";
import { tabbableIn } from "../../lib/focusTrap";
import OperationPanel, { useInFlightOperation, wordsFor } from "../operations/OperationPanel";
import { planOutcome, statusLabel } from "../operations/operationView";
import { isTerminal, useOperationRun, type OperationRun } from "../operations/useOperationRun";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import Dialog from "../primitives/Dialog";
import {
  adoptDoorLabel,
  adoptPartialLine,
  adoptProjectFacts,
  batchAdoptLabel,
  batchPlanningLine,
  batchTotalLine,
  bulkAdoptLabel,
} from "./adoptionRows";

/** One project's adopt door: the plan takes a single `Project.id`. */
export type AdoptTarget = { projectId: string; name: string; count: number };

type Props = {
  /** One target for a row's door, several for the bulk bar. Never empty. */
  targets: readonly AdoptTarget[];
  canContribute: boolean;
  /** Refresh the queue once a queued adopt completes. */
  onChanged: () => void;
  onClose: () => void;
};

/** Why Next and Skip cannot act while the current adopt is still running. */
const IN_FLIGHT_REASON = "Wait for this project's adopt to finish";

/**
 * What the batch dialog can Tab through.
 *
 * Deliberately not `DRAWER_TABBABLE_SELECTOR`: a batch row renders a refusal or a
 * "nothing to add" reason as PLAIN TEXT and never through `NoActionReason`,
 * whose `<a href>` "Open the project" link would be stranded in this ring, so the
 * dialog's only tabbable members are Close and - while it is offered - the one
 * confirm. If a row ever gains a link, this selector must grow
 * `, a[href]:not([tabindex="-1"])`.
 */
const BATCH_TABBABLE_SELECTOR = 'button:not([tabindex="-1"])';

/**
 * The confirmation surface for adopting one project's grown files, or a whole
 * selection of them.
 *
 * A row's door and the bulk bar both open this dialog, and the number of targets
 * is the whole difference between its two flows, so neither has to carry the
 * other's state: ONE project keeps the flow it has always had (its own plan, its
 * own review, its own `OperationPanel`), while a selection becomes ONE review
 * that lists every project and submits one adopt operation per project from a
 * single press. There is deliberately no hook in this component: the branch is
 * the target count alone.
 */
export default function AdoptBatchDialog(props: Props): ReactElement {
  if (props.targets.length > 1) return <AdoptBatchAll {...props} />;
  return <AdoptOneTarget {...props} />;
}

/**
 * ONE project's adopt: an adopt plan takes ONE `Project.id` and ignores params,
 * so a row's own door opens exactly the review it has always opened. This is the
 * single-target flow moved verbatim - with one target the Next/Skip branches
 * below can never render - and its footer is ALWAYS there: it is the escape
 * hatch when a plan is refused (a 409 leaves `operation` null, so no progress
 * stage ever appears to carry the operator onward), and Finish closes.
 */
function AdoptOneTarget({ targets, canContribute, onChanged, onClose }: Props): ReactElement {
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
  // One target wears the row's own door label, never the batch's project count.
  const heading = adoptDoorLabel(current.count);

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

/** One project's reported state, as the batch's list, totals and confirm read it. */
type Snapshot = {
  plan: OperationPlan | null;
  planFailure: string | null;
  submitFailure: string | null;
  operation: Operation | null;
  busy: boolean;
  settled: boolean;
  inFlight: Operation | null;
};

/** Whether a child has answered BOTH its lookup and its plan. An in-flight
 *  project answers with its row; there is no plan to wait for. */
function isReady(snapshot: Snapshot): boolean {
  return (
    snapshot.settled &&
    (snapshot.inFlight !== null || snapshot.plan !== null || snapshot.planFailure !== null)
  );
}

function sameSnapshot(left: Snapshot, right: Snapshot): boolean {
  return (
    left.plan === right.plan &&
    left.planFailure === right.planFailure &&
    left.submitFailure === right.submitFailure &&
    left.operation === right.operation &&
    left.busy === right.busy &&
    left.settled === right.settled &&
    left.inFlight === right.inFlight
  );
}

/** How one batch row reads, in precedence order: in flight, then refused, then
 *  eligible. Only an eligible row is counted in the label, the total or a
 *  submit. */
type Row =
  | { kind: "planning" }
  | { kind: "inFlight"; submittedBy: string; operation: Operation | null }
  | { kind: "eligible"; label: string; review: OperationReview }
  | { kind: "refused"; sentence: string };

/** One child's row, decided in one place so the list, the totals and the confirm
 *  can never disagree about which projects will be added. */
function rowOf(snapshot: Snapshot | undefined): Row {
  if (snapshot === undefined || !isReady(snapshot)) return { kind: "planning" };
  if (snapshot.inFlight !== null) {
    return {
      kind: "inFlight",
      submittedBy: snapshot.inFlight.submitted_by,
      operation: snapshot.operation,
    };
  }
  if (snapshot.plan !== null) {
    const outcome = planOutcome("adopt", snapshot.plan.review);
    if (outcome.kind === "action") {
      return { kind: "eligible", label: outcome.label, review: snapshot.plan.review };
    }
    return { kind: "refused", sentence: outcome.reason };
  }
  // `isReady` leaves one more answer: the plan was refused, and the server's
  // sentence is the one to show, verbatim.
  return { kind: "refused", sentence: snapshot.planFailure ?? "" };
}

type WatchProps = {
  target: AdoptTarget;
  canContribute: boolean;
  onChanged: () => void;
  /** The parent's runs, written during render and read only from the click. */
  runsRef: MutableRefObject<Map<string, OperationRun>>;
  onReport: (projectId: string, snapshot: Snapshot) => void;
};

/**
 * One project's headless runner: the lookup, the plan and the submit a batch
 * needs, with no controls of its own.
 *
 * The per-project in-flight lookup is load-bearing, not a nicety: the server
 * neither considers an already-queued adopt when it recomputes a plan nor takes
 * a lock when it inserts an operation, so a project whose adopt is still queued
 * could be queued a SECOND time over the same paths, and the newer row would
 * then retire the older one's undo. The lookup seeds the run instead, so the
 * parent names the project and leaves it out of the confirm.
 */
function AdoptTargetWatch({
  target,
  canContribute,
  onChanged,
  runsRef,
  onReport,
}: WatchProps): null {
  const lookup = useInFlightOperation("adopt", target.projectId, canContribute);
  const words = wordsFor("adopt");
  // `enabled` waits for the lookup's answer: `useOperationRun`'s adopt-seeding
  // effect is declared before its plan effect, so an in-flight project is seeded
  // before the plan read could fire and is never planned a second time.
  const run = useOperationRun({
    workflow: "adopt",
    target: target.projectId,
    enabled: canContribute && lookup.settled,
    adopt: lookup.operation,
    onChanged,
    planFailureFallback: words.planFailure,
    submitFailureFallback: words.submitFailure,
    pollFailureFallback: words.pollFailure,
    undoFailureFallback: words.undoFailure,
  });

  // Registered during render, the `OperationPanel` `inFlightIdRef` pattern: the
  // parent reads the map only from its click handler, so the entry it submits is
  // the run this render owns.
  runsRef.current.set(target.projectId, run);

  const { plan, planFailure, submitFailure, operation, busy } = run;
  const { settled } = lookup;
  const inFlight = lookup.operation;
  const reportRef = useRef(onReport);
  reportRef.current = onReport;
  // Deps are the REPORTED VALUES only: the report object is built inside the
  // effect, so a fresh identity every render can never drive a loop.
  useEffect(() => {
    reportRef.current(target.projectId, {
      plan,
      planFailure,
      submitFailure,
      operation,
      busy,
      settled,
      inFlight,
    });
  }, [target.projectId, plan, planFailure, submitFailure, operation, busy, settled, inFlight]);

  return null;
}

/**
 * Several projects' adopt, as ONE review.
 *
 * Every selected project gets its own plan (an adopt plan cannot cover two), and
 * the operator confirms them all at once: one press submits one adopt operation
 * per eligible project, each with its own `plan_id` and its own idempotency key,
 * so every project keeps its own row in the Operations queue and its own undo.
 * Nothing is rolled back across projects - a refusal or a failed submit is named
 * in its project's own row and the rest still run.
 *
 * A project already in flight is named and left out of the label, the total and
 * the submit; a refused or empty one is named with the server's sentence and
 * left out the same way. Close is the only other control.
 */
function AdoptBatchAll({ targets, canContribute, onChanged, onClose }: Props): ReactElement | null {
  // Per-instance ids: a bulk bar and a row's door both open this surface.
  const id = useId();
  const headingId = `${id}-heading`;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  // Each child's run, for the one click. Written during the children's render
  // and read ONLY from the handler below.
  const runsRef = useRef<Map<string, OperationRun>>(new Map());
  // The synchronous half of the one-gesture guard: set on the first click and
  // never cleared for the mount, so a second click in the same tick issues no
  // further submit at all.
  const submittingRef = useRef(false);
  const [snapshots, setSnapshots] = useState<Record<string, Snapshot>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  // The projects this round attempted, in target order, captured before the
  // first await. The partial count is derived from these and the snapshots in
  // render, never from a closure over the round.
  const [attemptedIds, setAttemptedIds] = useState<readonly string[]>([]);

  /** A child's latest state; the record is replaced only when it really changed. */
  function report(projectId: string, next: Snapshot): void {
    setSnapshots(previous => {
      const existing = previous[projectId];
      if (existing !== undefined && sameSnapshot(existing, next)) return previous;
      return { ...previous, [projectId]: next };
    });
  }

  // Focus must never be orphaned, because a caret on <body> (or on a control
  // that just went away or went disabled) kills both the tab trap and Escape for
  // the rest of the dialog. Runs on mount - Close is the initial home - and on
  // each phase change of the one gesture, and moves the caret ONLY when the
  // phase change orphaned it: a browser blurs a disabled control to <body>
  // (jsdom leaves it focused, so the `:disabled` arm is what covers the loading
  // window) and the confirm leaves the DOM when the round lands.
  useEffect(() => {
    const panel = panelRef.current;
    if (panel === null) return;
    const active = document.activeElement;
    const orphaned =
      active === null ||
      active === document.body ||
      active === panel ||
      (active instanceof HTMLElement && (active.matches(":disabled") || !panel.contains(active)));
    if (!orphaned) return;
    (closeRef.current ?? tabbableIn(panel, BATCH_TABBABLE_SELECTOR)[0] ?? panel).focus();
  }, [submitting, submitted]);

  const rows = targets.map(target => {
    const snapshot = snapshots[target.projectId];
    return { target, snapshot, row: rowOf(snapshot) };
  });

  let eligibleFiles = 0;
  let eligibleCount = 0;
  let refusedCount = 0;
  const eligibleIds: string[] = [];
  for (const entry of rows) {
    if (entry.row.kind === "eligible") {
      eligibleCount += 1;
      eligibleFiles += entry.row.review.members;
      eligibleIds.push(entry.target.projectId);
    } else if (entry.row.kind === "refused") {
      refusedCount += 1;
    }
  }

  // Every child has answered its lookup and its plan: only then can the batch
  // say what it will add, and only then may it be confirmed.
  const ready = rows.every(entry => entry.row.kind !== "planning");

  /** ONE gesture: every eligible project's plan, submitted in target order. */
  async function submitAll(): Promise<void> {
    // The synchronous guard: a second click dispatched before React re-renders
    // the loading control issues ZERO further submits.
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    // Captured BEFORE the first await, so a Close mid-round cannot drop the rest.
    const submits = eligibleIds.map(projectId => runsRef.current.get(projectId)?.submit);
    setAttemptedIds(eligibleIds);
    try {
      for (const submit of submits) {
        // One project's failure never stops the others: `submit` folds a refusal
        // into that project's own `submitFailure` and never rejects.
        await submit?.();
      }
    } finally {
      // The whole loop's terminal state, so even an unexpected throw lands it.
      setSubmitting(false);
      setSubmitted(true);
      onChanged();
    }
  }

  // Every control here writes into the library, so a role below contributor
  // mounts no child, issues no read and sees no dialog. The early return sits
  // after EVERY hook, and the children do not exist until it has passed.
  if (!canContribute) return null;

  const totalLine = ready
    ? batchTotalLine(eligibleFiles, eligibleCount, refusedCount)
    : batchPlanningLine(targets.length);
  // Derived in render from the reported snapshots: a project this round
  // attempted that holds no operation did not queue.
  const failedCount = attemptedIds.filter(
    projectId => snapshots[projectId]?.operation == null,
  ).length;
  // The confirm is offered while there is something it can add and it has not
  // been spent. While the round is in flight the SAME primary stays primary with
  // `loading` (§6.1: no disabled primary is ever rendered).
  const foot =
    ready && eligibleCount > 0 && !submitted ? (
      <Button
        variant="primary"
        data-adopt-batch-submit
        loading={submitting}
        onClick={() => void submitAll()}
      >
        {batchAdoptLabel(eligibleFiles, eligibleCount)}
      </Button>
    ) : undefined;

  return (
    <Dialog
      labelledBy={headingId}
      size="l"
      onClose={onClose}
      rootRef={panelRef}
      tabbableSelector={BATCH_TABBABLE_SELECTOR}
      wrapFromUnlistedFocus
      head={
        <div className="flex items-center justify-between gap-3">
          <h2 id={headingId}>{bulkAdoptLabel(targets.length)}</h2>
          <button
            ref={closeRef}
            type="button"
            className="px-3 py-1 rounded-md border border-panel-strong text-sm"
            onClick={onClose}
          >
            Close
          </button>
        </div>
      }
      bodyClassName="flex min-h-0 flex-col gap-3 overflow-auto"
      foot={foot}
    >
      <p role="status" data-adopt-batch-total>
        {totalLine}
      </p>
      <ul className="review-detail-facts" aria-label="Projects in this batch" data-adopt-batch-list>
        {rows.map(({ target, snapshot, row }) => (
          <li key={target.projectId} data-adopt-batch-project={target.projectId}>
            <h3 className="review-detail-title text-fg">{target.name}</h3>
            {row.kind === "planning" && <p data-adopt-batch-planning>Reading the plan</p>}
            {row.kind === "inFlight" &&
              (row.operation === null || !isTerminal(row.operation.status)) && (
                <p data-adopt-batch-inflight>
                  {`An operation for this project is already in flight (submitted by ${row.submittedBy}) - it is not queued again.`}
                </p>
              )}
            {row.kind === "eligible" && (
              <p data-adopt-batch-project-facts>{adoptProjectFacts(row.label, row.review)}</p>
            )}
            {row.kind === "refused" && (
              <p
                className="review-detail-reason text-danger"
                role="alert"
                data-adopt-batch-refused
              >
                {row.sentence}
              </p>
            )}
            {/* The row's own state the moment it has one, so a project that
                was already in flight carries the word once its run finishes and
                its in-flight line goes; a refused submit's sentence lands after
                the round. */}
            {snapshot !== undefined && snapshot.operation !== null && (
              <p data-adopt-batch-status={target.projectId}>
                {statusLabel(snapshot.operation.status)}
              </p>
            )}
            {submitted && snapshot !== undefined && snapshot.submitFailure !== null && (
              <p
                className="review-detail-reason text-danger"
                role="alert"
                data-adopt-batch-failure={target.projectId}
              >
                {snapshot.submitFailure}
              </p>
            )}
          </li>
        ))}
      </ul>
      {submitted && attemptedIds.length > 0 && failedCount > 0 && (
        <p className="review-note" role="status" data-adopt-batch-partial>
          {adoptPartialLine(failedCount, attemptedIds.length)}
        </p>
      )}
      {targets.map(target => (
        <AdoptTargetWatch
          key={target.projectId}
          target={target}
          canContribute={canContribute}
          onChanged={onChanged}
          runsRef={runsRef}
          onReport={report}
        />
      ))}
    </Dialog>
  );
}
