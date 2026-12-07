import type { ReactElement } from "react";

import { projectHref } from "../../lib/route";
import Link from "../Link";
import type { PlanOutcome } from "./operationView";

type Props = {
  /** The plan's `nothing` outcome: its reason, and the project that answers it
   *  when the server named one. */
  outcome: Extract<PlanOutcome, { kind: "nothing" }>;
  /** The door's attribute namespace: "create" renders data-create-*. */
  dataPrefix: string;
};

/**
 * The ONE surface that states "there is nothing to press, and here is why".
 *
 * Two doors reach a `nothing` outcome with two vocabularies (the shared review
 * and the one-click banner) and the server owns one sentence for each; one
 * renderer is what keeps that sentence verbatim, in one place, rather than a
 * paraphrase per door. The door it offers is the EXISTING project's own page,
 * never the create action: `project_create_service` answers `already_created` on
 * a dedupe hit and writes nothing, so a button here would promise work the run
 * would not do. "Nothing to do" is not a dead end.
 */
export default function NoActionReason({ outcome, dataPrefix }: Props): ReactElement {
  return (
    <>
      <p
        className="review-detail-reason"
        {...{ [`data-${dataPrefix}-no-action-reason`]: "true" }}
      >
        {outcome.reason}
      </p>
      {outcome.projectId !== null && (
        <Link
          to={projectHref(outcome.projectId)}
          className="text-xs"
          {...{ [`data-${dataPrefix}-no-action-door`]: "true" }}
        >
          Open the project
        </Link>
      )}
    </>
  );
}
