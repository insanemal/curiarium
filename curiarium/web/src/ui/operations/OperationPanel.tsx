import React from "react";

// Imported from the domain module, not the `../../lib/api` barrel: several
// suites replace that barrel with a fixed object, so a named import from it
// would come back `undefined` there (`useBundleDetect.ts` documents the same
// rule).
import {
  listOperations,
  type Operation,
  type OperationUndo,
} from "../../lib/api/operations";
import { UnauthorizedError } from "../../lib/api/http";
import { tabbableIn } from "../../lib/focusTrap";
import Button, { type ButtonSize } from "../primitives/Button";
import type { DisabledProps } from "../primitives/disabled";
import OperationProgress from "./OperationProgress";
import OperationReview from "./OperationReview";
import NoActionReason from "./NoActionReason";
import { isTerminal, useOperationRun, type OperationRun } from "./useOperationRun";
import {
  doneLine,
  inFlightFor,
  paramsMode,
  PLACEMENT_ACTION_LABEL,
  planOutcome,
  stateLine,
  stepLine,
  THUMB_STALE_MODE,
  workflowLabel,
} from "./operationView";

/**
 * One door for any workflow: the review the server computed, the ONE action that
 * submits it, and the progress popup that follows.
 *
 * The door supplies only its workflow, its target, its params and (optionally)
 * its own words; everything else is shared. `variant` covers the two shapes the
 * app already has: the review shown inline, or a trigger the operator presses
 * first. `render` lets a door add controls it owns (the archive entry picker).
 *
 * The in-flight lookup is a SERVER read on mount, so it holds across a reload: a
 * row the server already has for this exact (workflow, target) is adopted instead
 * of planning a second operation over the same paths.
 */

/** One workflow's seven sentences, so each door keeps its own words. */
export type OperationWords = {
  /** Why the plan could not be read. */
  planFailure: string;
  /** Why the submit was refused (a stale plan, work already queued). */
  submitFailure: string;
  /** Why one progress read failed; the row itself is unchanged. */
  pollFailure: string;
  /** Why the undo was refused. */
  undoFailure: string;
  /** The dialog's line for a cancelled run. */
  cancelledLine: string;
  /** The undo button's label. */
  undoLabel: string;
  /** The dialog's accessible name. */
  ariaLabel: string;
};

/** One workflow's default words, before a door overrides any of them. */
type WordShape = {
  /** The workflow as a noun phrase in the four failure sentences. */
  subject: string;
  cancelledLine: string;
  undoLabel: string;
  ariaLabel: string;
};

const WORD_SHAPES: Record<string, WordShape> = {
  "create-project": {
    subject: "the project",
    cancelledLine: "The create was cancelled.",
    undoLabel: "Undo this create",
    ariaLabel: "Create project progress",
  },
  "split-and-create": {
    subject: "the split",
    cancelledLine: "The split was cancelled.",
    undoLabel: "Undo this split",
    ariaLabel: "Split progress",
  },
  adopt: {
    subject: "the adopt",
    cancelledLine: "The adopt was cancelled.",
    undoLabel: "Undo this adopt",
    ariaLabel: "Adopt progress",
  },
  "extract-and-create": {
    subject: "the extraction",
    cancelledLine: "The extraction was cancelled.",
    undoLabel: "Undo this extraction",
    ariaLabel: "Extract and create progress",
  },
  extract: {
    subject: "the extraction",
    cancelledLine: "The extraction was cancelled.",
    undoLabel: "Undo this extraction",
    ariaLabel: "Extract progress",
  },
  "library-scan": {
    subject: "the scan",
    cancelledLine: "The scan was cancelled.",
    undoLabel: "Undo this scan",
    ariaLabel: "Scan progress",
  },
  "import-link": {
    subject: "the import",
    cancelledLine: "The import was cancelled.",
    undoLabel: "Undo this import",
    ariaLabel: "Import progress",
  },
  "import-zip": {
    subject: "the import",
    cancelledLine: "The import was cancelled.",
    undoLabel: "Undo this import",
    ariaLabel: "Import progress",
  },
  enrich: {
    subject: "the enrichment",
    cancelledLine: "The enrichment was cancelled.",
    undoLabel: "Undo this enrichment",
    ariaLabel: "Enrichment progress",
  },
  "regenerate-thumbs": {
    subject: "the thumbnail fill",
    cancelledLine: "The thumbnail fill was cancelled.",
    undoLabel: "Undo this thumbnail fill",
    ariaLabel: "Thumbnail fill progress",
  },
  relocate: {
    subject: "the move",
    cancelledLine: "Move cancelled. Nothing moved.",
    undoLabel: "Undo this move",
    ariaLabel: PLACEMENT_ACTION_LABEL,
  },
  "vocabulary-suggest": {
    subject: "the suggestion run",
    cancelledLine: "The suggestion run was cancelled.",
    undoLabel: "Undo this suggestion run",
    ariaLabel: "Find makers and systems progress",
  },
  "vocabulary-rebuild": {
    subject: "the rebuild",
    cancelledLine: "The rebuild was cancelled.",
    undoLabel: "Undo this rebuild",
    ariaLabel: "Rebuild suggestions progress",
  },
  "vocabulary-impact": {
    subject: "the impact refresh",
    cancelledLine: "The impact refresh was cancelled.",
    undoLabel: "Undo this impact refresh",
    ariaLabel: "Vocabulary impact progress",
  },
  "curator-measure": {
    subject: "the measure pass",
    cancelledLine: "The measure pass was cancelled.",
    undoLabel: "Undo this measure pass",
    ariaLabel: "Measure the library progress",
  },
};

/**
 * The default sentences for one workflow. They are the sentences its own panel
 * used before it moved to this door, so a door that re-points here must not
 * reword its failures. An unknown workflow still gets readable defaults, built
 * from its own key and never from a neighbour's noun.
 */
export function wordsFor(workflow: string, mode?: string): OperationWords {
  const shape = WORD_SHAPES[workflow];
  if (shape === undefined) {
    const label = workflowLabel(workflow, mode);
    return {
      planFailure: `Failed to plan ${label}.`,
      submitFailure: `Failed to submit ${label}.`,
      pollFailure: "Failed to read the operation.",
      undoFailure: `Failed to undo ${label}.`,
      cancelledLine: `${label} was cancelled.`,
      undoLabel: "Undo this operation",
      ariaLabel: `${label} progress`,
    };
  }
  // The thumbnail workflow's two modes own different nouns; the failure sentences
  // must name the run the operator actually started ("the thumbnail rebuild"
  // rather than "the thumbnail fill"). One workflow, one override - a second word
  // table for a single key would be a table that exists to hold one entry.
  const subject =
    workflow === "regenerate-thumbs" && mode === THUMB_STALE_MODE
      ? "the thumbnail rebuild"
      : shape.subject;
  return {
    planFailure: `Failed to plan ${subject}.`,
    submitFailure: `Failed to submit ${subject}.`,
    pollFailure: "Failed to read the operation.",
    undoFailure: `Failed to undo ${subject}.`,
    cancelledLine: shape.cancelledLine,
    undoLabel: shape.undoLabel,
    ariaLabel: shape.ariaLabel,
  };
}

/** How many rows the in-flight lookup asks for: more than enough to find the one
 *  active row for a target, and bounded so a busy ledger stays one small read. */
const IN_FLIGHT_LIMIT = 20;

/** What the in-flight lookup answers, and whether it has answered at all. */
type InFlightLookup = {
  /** The one active row for this exact (workflow, target), or null. */
  operation: Operation | null;
  /** False until the read settled. The plan READ waits for it, so a resumed panel
   *  never asks the server to re-plan work it is already running. */
  settled: boolean;
};

/**
 * The operation the server already has in flight for this exact (workflow,
 * target), or null.
 *
 * One read on mount, evaluated through `inFlightFor`, so the answer survives a
 * reload rather than being a client guess. A failed lookup is NOT the door's
 * failure: the review outranks it, so nothing is shown and the operator can still
 * start the work. A 401 is the host's cue to sign the operator out.
 *
 * Exported because a host that owns its own run has to do this read ITSELF: the
 * panel skips both its lookup and its plan when a run is injected (`injected`
 * below), so the door it renders cannot be the one who remembers a row a reload
 * left behind. `useProjectAdoptPlan` is that host - it passes the answer back in
 * as `useOperationRun`'s `adopt`, which is what makes the resume rule hold for
 * the project page the same way it holds for every panel that plans here.
 */
export function useInFlightOperation(
  workflow: string,
  target: string,
  enabled: boolean,
  onUnauthorized?: () => void,
): InFlightLookup {
  const [lookup, setLookup] = React.useState<InFlightLookup>({
    operation: null,
    settled: false,
  });
  const unauthorizedRef = React.useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;

  React.useEffect(() => {
    if (!enabled) return;
    // A new workflow or target invalidates the old answer: adopting the previous
    // target's row would block this door over work that belongs to another one.
    setLookup({ operation: null, settled: false });
    let live = true;
    listOperations({ workflow, target, limit: IN_FLIGHT_LIMIT })
      .then(rows => {
        if (live) setLookup({ operation: inFlightFor(rows, workflow, target), settled: true });
      })
      .catch((err: unknown) => {
        if (!live) return;
        if (err instanceof UnauthorizedError) {
          unauthorizedRef.current?.();
          return;
        }
        setLookup({ operation: null, settled: true });
      });
    return () => {
      live = false;
    };
  }, [workflow, target, enabled]);

  return lookup;
}

type Props = {
  workflow: string;
  target: string;
  params?: Record<string, unknown>;
  canContribute: boolean;
  words?: Partial<OperationWords>;
  /** "always" shows the review inline (the default); "trigger" shows a button
   *  first and opens the review from it (the archive door's two-stage shape);
   *  "one-click" renders the action button ALONE, for a host that already owns
   *  the review (the project banner, whose "What will happen" dialog is the one
   *  place the plan's detail is read). */
  variant?: "always" | "trigger" | "one-click";
  /** The trigger button's label, for variant="trigger". */
  triggerLabel?: string;
  /**
   * The door's own weight in a title row: a secondary trigger is a queue whose
   * primary action is a row, not the scan. Only the ENABLED trigger changes
   * look; a disabled door already renders secondary WITH its reason (§6.1).
   */
  triggerVariant?: "primary" | "secondary";
  onChanged?: () => void;
  /** Fired once a row THIS door queued appears, before it finishes: the shell's
   *  active-work chip can adopt the row it just submitted instead of waiting for
   *  the run to end. The panel owns this signal; the runner's completion signal
   *  stays `onChanged`. */
  onSubmitted?: () => void;
  onUnauthorized?: () => void;
  /** Called once per operation that reaches `done`, with the row: the archive
   *  door maps the extract step's report out of it. */
  onResult?: (operation: Operation) => void;
  /** Extra controls the door owns, rendered under the review (the entry picker). */
  render?: (run: OperationRun) => React.ReactNode;
  /** The door's attribute namespace: "split" yields data-split-* etc. */
  dataPrefix?: string;
  /** The door's order: its one action above the plan narration. The bundle door's
   *  archive/ready rows ask for it; every other door leaves it false. */
  reviewActionFirst?: boolean;
  /** Fired after a CONFIRMED undo, with the server's answer, so the door can
   *  announce what was folded back. `undone: false` is not a change and does not
   *  fire. */
  onUndo?: (answer: OperationUndo) => void;
  /** A write outside this panel owns this target: a BUSY state, not a
   *  precondition. The door keeps its label and shows the spinner, exactly as it
   *  does while it submits its own request. */
  loading?: boolean;
  /** The door's own EXTRA layout classes (`self-start`), never a look: the look is
   *  the primitive's, and a caller that re-skins the trigger would be a second
   *  button style. */
  triggerClassName?: string;
  /** The archive door's compact row trigger beside its full detail one. */
  triggerSize?: ButtonSize;
  /** The row as it changes, so a host that keys its own mount on "is something on
   *  screen" can follow it. */
  onOperation?: (operation: Operation | null) => void;
  /**
   * Whether a run that FINISHES narrates the finish here. True by default, so
   * every door that owns its own narration reads exactly as before; a host whose
   * title row states the finish itself passes `false`, and the popup steps aside
   * rather than printing the same news twice.
   *
   * Done only: a failed or cancelled run keeps its popup and its sentence
   * whatever this says, because a refusal is the one line the operator must never
   * have to hunt for. The runner's callbacks still fire, so the shell's work chip
   * still hears the finish from a door that stopped drawing it.
   */
  inlineDone?: boolean;
  /**
   * A PRECONDITION the host owns: another write is in flight on the same archive,
   * or the row cannot be created at all. A disabled control has to say why
   * (DESIGN-SYSTEM §6.1), so this is `disabledWithReason`'s union rather than a
   * boolean - the flag and its sentence travel together, and a door cannot be
   * shut without naming what shut it (F13). Nested rather than spread flat into
   * the props because this panel's own suites type their overrides as
   * `Partial<ComponentProps<typeof OperationPanel>>`, and a union in the props
   * type makes that spread unassignable (a `Partial` of `{disabled: true;
   * reason: string}` has both keys optional, which no member of the union
   * accepts).
   */
  gate?: DisabledProps;
  /**
   * A run the HOST owns, for a screen that needs the same plan in more than one
   * place.
   *
   * The project page is that screen: its banner sentence, its "Add N files"
   * label, its "What will happen" dialog and the tree's pending nodes are four
   * renderings of ONE `review`, and four panels would have been four plans that
   * could disagree (CRITIQUE F1/F2). The host creates the run with
   * `useOperationRun` and hands it here, so this panel narrates and submits the
   * same object the rest of the page reads.
   *
   * The panel still calls its own `useOperationRun` unconditionally - hooks
   * cannot be conditional - but it is handed `enabled: false`, so an injected
   * panel issues no second plan and no second in-flight lookup. `ProjectPage`
   * and `OperationPanel.test` both pin that: a seam that silently used the wrong
   * run would fail as a DEAD SUBMIT BUTTON, not as a type error, which is why
   * the injected path asserts busy, progress and undo and not just the label.
   */
  injectedRun?: OperationRun;
};

/** What this panel can Tab through. Deliberately not `DRAWER_TABBABLE_SELECTOR`:
 *  that one also carries `summary` and `a[href]`, which this panel never renders,
 *  so a Tab could wrap onto a member that does not exist. */
const PANEL_TABBABLE_SELECTOR =
  'button:not([tabindex="-1"]), input:not([tabindex="-1"]), select:not([tabindex="-1"]), [role="listbox"]';

type TriggerProps = {
  label: string;
  size: ButtonSize;
  /** The look an ENABLED trigger wears; a disabled door is always secondary. */
  variant: "primary" | "secondary";
  className?: string;
  /** The panel's own busy state: a submit or a plan read is in flight. */
  busy: boolean;
  /** The `data-*` flag the door's own suites read. */
  flags: Record<string, string>;
  onClick: () => void;
  /** Null when the door may act; the sentence when a precondition refuses it. */
  gate: DisabledProps;
};

/**
 * The door's ONE control, in the one place its look is decided.
 *
 * A disabled primary button is not allowed (§6.1): a door that cannot act is not
 * the page's outcome, so a precondition renders secondary WITH its reason as the
 * tooltip. Busy is not a precondition - a busy door keeps the primary look, its
 * label and its width, and turns the spinner on.
 */
function TriggerButton({ label, size, variant, className, busy, flags, onClick, gate }: TriggerProps): React.ReactElement {
  if (gate.disabled === true) {
    return (
      <Button
        variant="secondary"
        size={size}
        className={className}
        disabled
        reason={gate.reason}
        onClick={onClick}
        {...flags}
      >
        {label}
      </Button>
    );
  }
  return (
    <Button
      variant={variant}
      size={size}
      className={className}
      loading={busy}
      onClick={onClick}
      {...flags}
    >
      {label}
    </Button>
  );
}

export default function OperationPanel(props: Props): React.ReactElement | null {
  const {
    workflow,
    target,
    params,
    canContribute,
    words,
    variant = "always",
    triggerLabel,
    triggerVariant = "primary",
    onChanged,
    onSubmitted,
    onUnauthorized,
    onResult,
    render,
    dataPrefix,
    onUndo,
    gate = { disabled: false },
    loading,
    triggerClassName,
    triggerSize = "default",
    onOperation,
    inlineDone = true,
    injectedRun,
    reviewActionFirst,
  } = props;

  // An injected run is the host's, so this panel plans nothing of its own. The
  // hook below is STILL CALLED (hooks are unconditional) but with `enabled:
  // false`, which makes it issue no read and no lookup - the rules-of-hooks lint
  // and a `useOperationRun` that did nothing are what keep this honest.
  const injected = injectedRun !== undefined;

  // The mode the door is going to SUBMIT, read out of its own params: the dialog
  // must narrate the run that will actually happen (a stale door's zero plan is
  // "no thumbnails to re-encode", not "no missing thumbnails"). After a reload
  // the finished step's own `result.mode` still outranks this in `stepLine` and
  // `doneLine`, so a resumed row narrates from the row.
  const mode = paramsMode(params);
  const copy: OperationWords = { ...wordsFor(workflow, mode), ...words };
  const prefix = dataPrefix ?? "operation";
  const [revealed, setRevealed] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement | null>(null);

  // Every hook runs before the viewer gate, so the hook order never changes. The
  // lookup and the plan are two independent READS issued on mount: the plan must
  // not wait for the lookup, because a lookup that is slow (or that the host's
  // test harness answers late) would leave the operator staring at nothing while
  // a READ they already paid for was held back. The lookup only decides what the
  // runner ADOPTS, and until it answers the review is simply the honest shape.
  const lookup = useInFlightOperation(
    workflow,
    target,
    canContribute && !injected,
    onUnauthorized,
  );
  const inFlight = injected ? null : lookup.operation;
  // A trigger door plans on PRESS, not on offer: `variant="always"` shows the
  // review the moment it mounts, and a trigger has nothing to review until the
  // operator asks for it. Without this gate, moving the active row would post a
  // plan for every row it passed. A one-click door submits the host's plan, so it
  // has nothing to plan either.
  const ownRun = useOperationRun({
    workflow,
    target,
    params,
    enabled: canContribute && !injected && (variant === "always" || revealed),
    adopt: inFlight,
    onChanged,
    onUnauthorized,
    planFailureFallback: copy.planFailure,
    submitFailureFallback: copy.submitFailure,
    pollFailureFallback: copy.pollFailure,
    undoFailureFallback: copy.undoFailure,
  });
  const run = injectedRun ?? ownRun;

  const { plan, planFailure, submitFailure, operation, busy, orderedSteps, pollFailure, undoFailure } =
    run;

  // The host hears about the row as it changes (null when nothing is on screen),
  // so a host that keys its own mount on "is something running" can follow the
  // same identity the panel is narrating.
  const onOperationRef = React.useRef(onOperation);
  onOperationRef.current = onOperation;
  React.useEffect(() => {
    onOperationRef.current?.(operation);
  }, [operation]);

  // The host hears about a completed operation once per ID: the archive door maps
  // the extract step's report out of the row, and a re-poll of the same row must
  // not map it twice.
  const reportedRef = React.useRef<string | null>(null);
  const onResultRef = React.useRef(onResult);
  onResultRef.current = onResult;
  React.useEffect(() => {
    if (operation === null || operation.status !== "done") return;
    if (reportedRef.current === operation.id) return;
    reportedRef.current = operation.id;
    onResultRef.current?.(operation);
  }, [operation]);

  // The ID of the row this panel's own in-flight lookup found at MOUNT. Assigned
  // during render, not in an effect: an effect would be one render stale on the
  // adopt -> `operation` transition this guard exists for.
  const inFlightIdRef = React.useRef<string | null>(null);
  inFlightIdRef.current = inFlight?.id ?? null;

  // A submit is news before the run finishes: when a row this panel QUEUED first
  // appears, the host hears about it once, by ID, so the chip can follow it.
  //
  // A row found already in flight at mount was queued by another mount, so
  // adopting it is not a submit and announces nothing: announcing it refetched
  // the host's library on a mere navigation (entering the Library during a
  // running scan, Mf-ifmn - App.missing.test.tsx pins the tree as stale until
  // the run finishes). The same reason `useOperationRun`'s `changedReported`
  // primes a row that was already terminal at mount: the host must not hear
  // about work it did not start.
  const submittedRef = React.useRef<string | null>(null);
  const onSubmittedRef = React.useRef(onSubmitted);
  onSubmittedRef.current = onSubmitted;
  React.useEffect(() => {
    if (operation === null || submittedRef.current === operation.id) return;
    if (operation.id === inFlightIdRef.current) return;
    submittedRef.current = operation.id;
    onSubmittedRef.current?.();
  }, [operation]);

  const stage =
    operation !== null
      ? `progress:${operation.status}`
      : plan !== null
        ? busy
          ? "submitting"
          : "review"
        : revealed
          ? "planning"
          : "trigger";
  const previousStageRef = React.useRef(stage);
  React.useEffect(() => {
    if (previousStageRef.current === stage) return;
    previousStageRef.current = stage;
    const container = containerRef.current;
    if (container === null) return;
    const active = document.activeElement;
    // A live control the operator is using keeps the caret: only a caret the stage
    // change orphaned moves on to the new stage - one that fell to the document, or
    // one sitting on the panel's own placeholder home, or one left on a control the
    // new stage DISABLED (a browser blurs that to <body>, where neither a host's
    // Escape handler nor the dialog's trap can reach it; jsdom leaves it focused,
    // so the case has to be named rather than inferred from the document).
    const orphaned =
      active === null ||
      active === document.body ||
      active === container ||
      (active instanceof HTMLElement && active.matches(":disabled"));
    if (!orphaned) return;
    // The stage's ONE action is its home when it has one. A door's own controls
    // (the entry picker) usually sit BEFORE the action in document order, and
    // landing on one of those would make the operator walk past the button the
    // stage exists for; with `reviewActionFirst` the action is FIRST in document
    // order and the picker follows it. Either way the selector lands on the
    // action, so the order is the door's choice and this home does not change.
    const action = container.querySelector<HTMLElement>(
      `[data-${prefix}-action-button]:not([disabled])`,
    );
    (action ?? tabbableIn(container, PANEL_TABBABLE_SELECTOR)[0] ?? container).focus();
  }, [stage, prefix]);

  // Every control here writes into the library, so a role below contributor gets
  // no control at all. The early return sits after every hook.
  if (!canContribute) return null;

  const flag = (name: string): Record<string, string> => ({ [`data-${prefix}-${name}`]: "true" });

  // `useOperationRun.undo` already reports a CONFIRMED fold to `onChanged`
  // (`undone: false` means the server changed nothing), so this only forwards the
  // click: calling the host again here would refetch the library twice per undo.
  async function undo(): Promise<void> {
    const answer = await run.undo();
    // `undone: false` is not a change, so it is not news for the door.
    if (answer !== null && answer.undone) onUndo?.(answer);
  }

  // The stage's own focus home, so a door that swaps one control for another
  // never drops the caret on <body>: a host's Escape handler lives on an ancestor,
  // and a browser (and jsdom) blurs a removed control to the document, which is
  // outside every handler the host installed. Only a caret that the removal
  // actually orphaned is moved - one the operator parked inside the panel stays
  // where it is, and one the host owns is left alone.
  const extra = render?.(run) ?? null;
  // Every control the panel offers is refused while a request is in flight, and
  // while the caller says another write is already running on this target.
  const controlsOff = busy || loading === true || gate.disabled === true;
  // The plan's ONE outcome, decided once outside this panel: an action to press
  // or the reason there is nothing to press. A plan is a round trip already
  // spent, so these are the only two answers it may end in.
  const outcome =
    plan === null ? null : planOutcome(workflow, plan.review, params);

  // A trigger door's control comes back once the run has ENDED, beside the
  // narration: the operator may want a second extract of the same archive, and a
  // door that offered its control exactly once would have lost the capability the
  // old stage machine kept. A one-per-mount idempotency key makes a replay answer
  // the operation this mount already queued.
  const ended = operation !== null && isTerminal(operation.status);
  const showTrigger =
    variant === "trigger" &&
    inFlight === null &&
    ((!revealed && operation === null) || ended);
  const showReview =
    inFlight === null &&
    operation === null &&
    plan !== null &&
    (variant === "always" || revealed);
  // A one-click door shows its action and nothing else: the review it would have
  // rendered is the host's, drawn in the host's own dialog. The button is the
  // RUN's, so an injected plan that has not answered yet renders nothing - it
  // never offers a count the operator could not be given.
  const showOneClick =
    variant === "one-click" &&
    inFlight === null &&
    operation === null &&
    outcome !== null &&
    outcome.kind === "action";

  return (
    <div ref={containerRef} tabIndex={-1} className="flex flex-col gap-2">
      {planFailure !== null && (
        <span className="review-detail-reason text-danger" role="alert" {...flag("plan-failure")}>
          {planFailure}
        </span>
      )}
      {submitFailure !== null && (
        <span
          className="review-detail-reason text-danger"
          role="alert"
          {...flag("submit-failure")}
        >
          {submitFailure}
        </span>
      )}

      {/* A row for this exact target is already in flight: it is shown INSTEAD of
          the review, and no confirm is offered - a second submit would queue a
          second operation over the same paths. */}
      {inFlight !== null && (
        <p className="text-sm" {...flag("in-flight")}>
          {`An operation for this target is already in flight (submitted by ${inFlight.submitted_by}) - showing it instead of starting a second one.`}
        </p>
      )}

      {showTrigger && (
        <TriggerButton
          label={triggerLabel ?? workflowLabel(workflow, mode)}
          size={triggerSize}
          variant={triggerVariant}
          className={triggerClassName}
          busy={busy || loading === true}
          flags={flag("trigger")}
          gate={gate}
          onClick={() => {
            setRevealed(true);
            // A finished run's trigger puts the door back on its review; a fresh
            // one only opens it.
            if (ended) run.reset();
          }}
        />
      )}

      {showOneClick && outcome !== null && outcome.kind === "action" && (
        <TriggerButton
          label={outcome.label}
          size={triggerSize}
          variant={triggerVariant}
          className={triggerClassName}
          busy={controlsOff}
          flags={flag("action")}
          gate={gate}
          onClick={() => void run.submit()}
        />
      )}

      {/* The one-click door reaches a `nothing` outcome too (an adopt with no
          grown files). Without this branch it rendered NOTHING AT ALL - the
          plan was computed and its reason dropped on the floor. */}
      {variant === "one-click" &&
        inFlight === null &&
        operation === null &&
        outcome !== null &&
        outcome.kind === "nothing" && (
          <NoActionReason outcome={outcome} dataPrefix={prefix} />
        )}

      {/* The plan is a READ the click does not wait for: between the press and the
          answer the door shows that it heard, instead of nothing at all. */}
      {variant === "trigger" &&
        revealed &&
        plan === null &&
        planFailure === null &&
        operation === null &&
        inFlight === null && (
          <Button
            variant="primary"
            size={triggerSize}
            className={triggerClassName}
            loading
            {...flag("planning")}
          >
            Planning...
          </Button>
        )}

      {/* A submit is a request the review's button already disabled: the status
          line is what says the press was heard before the row exists. */}
      {busy && operation === null && plan !== null && (
        <p role="status" className="text-sm text-muted" {...flag("submitting")}>
          Submitting...
        </p>
      )}

      {!showTrigger && showReview && plan !== null && outcome !== null && (
        <OperationReview
          plan={plan}
          action={outcome}
          busy={controlsOff}
          onConfirm={() => void run.submit()}
          dataPrefix={prefix}
          actionFirst={reviewActionFirst === true}
        >
          {extra}
        </OperationReview>
      )}

      {operation !== null && (inlineDone || operation.status !== "done") && (
        <OperationProgress
          operation={operation}
          plan={plan}
          orderedSteps={orderedSteps}
          pollFailure={pollFailure}
          undoFailure={undoFailure}
          busy={busy}
          onUndo={() => void undo()}
          canUndo={workflow !== "vocabulary-suggest"}
          dataPrefix={prefix}
          ariaLabel={copy.ariaLabel}
          stateLine={status => stateLine(workflow, status, mode)}
          stepLine={step => stepLine(step, mode)}
          doneLine={(operation, plan) => doneLine(workflow, operation, plan, mode)}
          cancelledLine={copy.cancelledLine}
          undoLabel={copy.undoLabel}
        />
      )}

      {/* Once the review is gone, the door's controls sit beside the popup so a
          selection can still be changed mid-run. */}
      {operation !== null && extra}
    </div>
  );
}
