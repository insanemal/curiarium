import type { ReactElement } from "react";

import type { OperationPlan } from "../../lib/api/operations";
import OperationReview from "../operations/OperationReview";
import Dialog from "../primitives/Dialog";

type Props = {
  /** The page's one plan. Its `review` is the only source of every number here. */
  plan: OperationPlan;
  onClose: () => void;
};

/**
 * "What will happen": the server's plan, in one dialog, READ-ONLY.
 *
 * It is `OperationReview` - the same surface every workflow shares - with
 * `action={{ kind: "host" }}`. `host` says the dialog owns no action because the
 * banner's own action does: it renders the facts and no button at all. That is
 * different from "there is nothing to do", which states its reason. So the dialog
 * can only ever describe, and the ONE submit path from this page is the banner's
 * action. Two buttons for one plan, forty lines apart, is how the old screen
 * ended up with three (CRITIQUE F13).
 *
 * A dialog and not an inline panel because the banner is one line: an operator
 * who wants the plan asks for it, reads it, and dismisses it without the page
 * jumping under the answer.
 */
export default function ProjectPlanDialog({ plan, onClose }: Props): ReactElement {
  return (
    <Dialog
      labelledBy="project-plan-title"
      size="m"
      onClose={onClose}
      head={<h2 id="project-plan-title">What will happen</h2>}
      bodyClassName="flex flex-col gap-3 text-sm"
      foot={
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      <OperationReview
        plan={plan}
        action={{ kind: "host" }}
        // Nothing in this dialog submits, so nothing here can be busy.
        busy={false}
        onConfirm={() => {}}
        dataPrefix="adopt-plan"
      />
    </Dialog>
  );
}
