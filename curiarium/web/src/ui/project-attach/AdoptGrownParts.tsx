import React from "react";

// Imported from the domain module, not the `../../lib/api` barrel: several
// suites replace that barrel with a fixed object, so a named import from it
// would come back `undefined` there (`useBundleDetect.ts` documents the same
// rule).
import type { Operation, OperationUndo } from "../../lib/api/operations";
import { notifyInfo } from "../../lib/toast";
import OperationPanel from "../operations/OperationPanel";
import type { OperationRun } from "../operations/useOperationRun";
import { runIsActive } from "../project-page/useProjectAdoptPlan";

type Props = {
  /**
   * The page's ONE adopt run (`useProjectAdoptPlan`).
   *
   * This door does not plan: the banner above it, the "What will happen" dialog
   * beside it and the tree's pending nodes all read the same `plan.review`, and a
   * second `useOperationRun` here would be a second plan that could disagree with
   * the sentence the operator just read (CRITIQUE F1). The panel is handed the
   * run through `injectedRun`, so the label it draws is the page's plan's label,
   * character for character.
   */
  run: OperationRun;
  /** The project the run submits against. */
  projectId: string;
  /** The host's completion signal: refetch the project, its members and the drift. */
  onChanged?: () => void;
  /** Session expiry is the host's news, not this control's. */
  onUnauthorized?: () => void;
  /**
   * Whether this control currently has a run to show. The banner that hosts it
   * is keyed on a count the run itself drives to zero - so without this the host
   * would unmount the control the instant the adopt finished, taking the result
   * line and the undo button with it. `true` while a submitted operation is on
   * screen, `false` again once it has been undone.
   */
  onActiveChange?: (active: boolean) => void;
  /**
   * Asks the page for a fresh plan.
   *
   * An adopt plan is CONSUMED by its run: after a confirmed undo the run holds a
   * row that has been rolled back, the panel has nothing left to offer, and a
   * re-submit of the old `plan_id` would be refused as stale. Re-planning is what
   * puts the action back - and it happens only after an UNDO, because a run that
   * finished normally has changed the project and the operator's next move is to
   * read the result, not to adopt the same files again.
   */
  onReplan?: () => void;
};

/** The news an undo answers with, in the host's toast. The member count is the
 *  server's own answer, so a leg that removed nothing says nothing extra. */
function announceUndo(answer: OperationUndo): void {
  notifyInfo(
    "Adopt undone",
    answer.members_removed
      ? { details: [`${answer.members_removed} files removed`] }
      : undefined,
  );
}

/**
 * The project page's grown-folder action: the banner's ONE action, labelled with
 * the outcome ("Add 171 files in 8 groups") and never with the subsystem.
 *
 * The review, the state machine and the dialog live in
 * `ui/operations/OperationPanel`, so this file is the ADOPT's door - its host
 * contract and its undo announcement - and not a second implementation. The run
 * itself belongs to the page (`useProjectAdoptPlan`); `variant="one-click"` makes
 * the panel draw the action alone, because the plan's detail is the page's
 * "What will happen" dialog and not a second copy under the banner.
 */
export default function AdoptGrownParts(props: Props): React.ReactElement {
  const { run, projectId, onChanged, onUnauthorized, onActiveChange, onReplan } = props;

  // The host hears only a TRANSITION: the panel reports the row on every change
  // (and on mount with `null`), so re-reporting the same answer would fight a
  // host that stores it as state.
  const activeRef = React.useRef<boolean | null>(null);

  function reportActive(operation: Operation | null): void {
    const active = runIsActive(operation);
    if (activeRef.current === active) return;
    activeRef.current = active;
    onActiveChange?.(active);
  }

  return (
    <OperationPanel
      workflow="adopt"
      target={projectId}
      canContribute
      injectedRun={run}
      variant="one-click"
      onChanged={onChanged}
      onUnauthorized={onUnauthorized}
      dataPrefix="adopt"
      onUndo={answer => {
        announceUndo(answer);
        // The run was rolled back, so its plan is spent: `reset` clears the row
        // (which lets the action render again) and `onReplan` asks the server for
        // the plan that is true now. Without both the banner would keep offering
        // a button that could only ever fail.
        run.reset();
        onReplan?.();
      }}
      onOperation={reportActive}
    />
  );
}
