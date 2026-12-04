import { AlertTriangle } from "lucide-react";
import { useState, type ReactElement } from "react";

import type { OperationPlan } from "../../lib/api/operations";
import type { ProjectBundleDrift } from "../../lib/api/projects";
import type { OperationRun } from "../operations/useOperationRun";
import Button from "../primitives/Button";
import AdoptGrownParts from "../project-attach/AdoptGrownParts";
import { driftNoticeLine } from "../projectBundleDrift";
import ProjectPlanDialog from "./ProjectPlanDialog";
import type { PendingNumbers } from "./projectPageCounts";
import { LOOSE_ROW_LABEL } from "./projectPageCounts";

type Props = {
  /** The plan whose `review` every number in this banner comes from. */
  plan: OperationPlan | null;
  /** The plan in files, already reduced by `pendingOf`. */
  pending: PendingNumbers | null;
  /** The drift read, for the parts sentence a viewer or a failed plan falls back to. */
  drift: ProjectBundleDrift;
  /** The page's ONE adopt run: this banner's action submits it. */
  run: OperationRun;
  projectId: string;
  canContribute: boolean;
  /** True while the run has a row on screen, so the banner survives its own success. */
  active: boolean;
  onActiveChange: (active: boolean) => void;
  onChanged: () => void;
  onUnauthorized?: () => void;
  /** Ask for a fresh plan; the run calls it after a confirmed undo. */
  onReplan: () => void;
};

/**
 * The one sentence about the folder's extra files, and the one action that adds
 * them.
 *
 * The banner exists because the folder this project was made from can grow, and
 * the page's oldest defect was telling that story three times with three
 * different numbers (CRITIQUE F1). So:
 *
 * - the FILE sentence is built from `plan.review` alone, through the `pending`
 *   numbers the page already reduced, and it is the only sentence that may say
 *   "files" and a group count;
 * - the PARTS sentence (the fallback) is `driftNoticeLine`, built from the drift
 *   read, which counts models - so it is the only sentence that may say "parts".
 *   It is what a viewer sees, and what a plan that has not answered (or one the
 *   planner refused with a 409) leaves behind;
 * - the action's label is `actionLabel("adopt", plan.review)`, the same function
 *   the panel draws the button with, so the sentence and the button cannot
 *   disagree;
 * - the loose bucket is named as `loose files` and is NOT counted as a group,
 *   which is the whole of the F1 8-vs-9 discrepancy.
 *
 * The banner renders nothing at all when there is nothing to say: a project with
 * no `_bundle` marker, a folder that has not grown, and a planner that answered
 * "already holds every file" (a 409, so no plan and a drift of zero) all get
 * silence rather than a zero.
 */
export default function ProjectDriftBanner({
  plan,
  pending,
  drift,
  run,
  projectId,
  canContribute,
  active,
  onActiveChange,
  onChanged,
  onUnauthorized,
  onReplan,
}: Props): ReactElement | null {
  const [planOpen, setPlanOpen] = useState(false);

  // The fallback sentence is the drift read's own, and it is null for every
  // state that has nothing to report (no marker, a zero count, an unanswered
  // count).
  const partsLine = driftNoticeLine(drift.state, drift.count);
  // The run may still be on the server when the drift has already been driven to
  // zero by the run itself; keeping the banner mounted is what lets the operator
  // read the result line and press the undo. `run.operation` is the row ITSELF and
  // not the `active` flag `AdoptGrownParts` reports, because that report comes from
  // the panel this guard decides to mount: a row restored from the server after a
  // reload (a plan that never answered, so `pending` is null) would otherwise have
  // nothing to unmount it from.
  const running = run.operation !== null;
  if (pending === null && partsLine === null && !active && !running) return null;

  const filesLine = pending !== null && pending.files > 0;
  const groups = pending === null ? 0 : pending.groups;
  const loose = pending === null ? 0 : pending.loose;
  // Only a contributor may adopt, so only a contributor gets the control; a
  // viewer still reads the sentence, which is true whoever is looking.
  const canAdopt = canContribute && plan !== null && plan.review.members > 0;

  return (
    <div
      data-bundle-drift="true"
      className="banner banner-warning"
      role="status"
      aria-label="Files in this project's folder that are not in the project"
    >
      <AlertTriangle aria-hidden="true" />
      <div className="banner-txt">
        {filesLine ? (
          <>
            <strong className="num">{pending.files} files</strong> in this project&apos;s
            folder aren&apos;t in the project yet{" "}
            <span className="muted num">
              — {groupClause(groups)}, {looseClause(loose)}, listed at the bottom of the tree
            </span>
          </>
        ) : (
          <span className="muted">{partsLine}</span>
        )}
      </div>

      {canAdopt && (
        /* The plan's detail lives HERE, in one dialog, and not also under the
           banner: two renderings of one plan is how the page used to disagree
           with itself. */
        <Button variant="ghost" size="sm" onClick={() => setPlanOpen(true)}>
          What will happen
        </Button>
      )}

      {/* Mounted exactly ONCE, and whenever a row is on screen: the panel draws
          the action from a plan that has not answered as nothing, and draws the
          progress dialog from a submitted row. `active` keeps it mounted after
          the run has driven the drift to zero, which is when the result line and
          the undo are the whole point; `running` is the same promise for a row
          this mount did not submit (a reload during an adopt), where `active` has
          not been reported yet and there may be no plan to draw an action from. */}
      {canContribute && (canAdopt || active || running) && (
        <AdoptGrownParts
          run={run}
          projectId={projectId}
          onChanged={onChanged}
          onUnauthorized={onUnauthorized}
          onActiveChange={onActiveChange}
          onReplan={onReplan}
        />
      )}

      {planOpen && plan !== null && (
        <ProjectPlanDialog plan={plan} onClose={() => setPlanOpen(false)} />
      )}
    </div>
  );
}

/** "8 groups" / "1 group" / "no named groups". */
function groupClause(count: number): string {
  if (count === 0) return "no groups";
  return count === 1 ? "1 group" : `${count} groups`;
}

/** "12 loose files" / "no loose files", named so the bucket is never a group. */
function looseClause(count: number): string {
  if (count === 0) return `no ${LOOSE_ROW_LABEL.toLowerCase()}`;
  const noun = count === 1 ? "loose file" : "loose files";
  return `${count} ${noun}`;
}
