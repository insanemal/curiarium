import React from "react";

import type { OperationPlan, OperationReview as Review } from "../../lib/api/operations";
import NoActionReason from "./NoActionReason";
import {
  excludedLine,
  extractCoverLine,
  extractGroupLine,
  operationActionLabel,
  operationMoveLine,
  planSteps,
  projectLine,
  reviewFacts,
  workflowLabel,
  type ReviewAction,
} from "./operationView";

/**
 * The ONE review surface every workflow shares: what the plan would do, stated
 * once in one shape.
 *
 * Every sentence comes from `operationView`, so a door cannot word a move, a
 * count or a group differently from this surface. The two headings and the
 * empty-exclusion line are the only words this file owns. `dataPrefix` is the
 * door's attribute namespace ("split" renders `data-split-*`), and `action` is
 * the plan's outcome decided ONCE in `operationView.planOutcome`, so "no button"
 * and "no reason" cannot both happen: an `action` renders the button, a
 * `nothing` renders the server's reason and the door to what can act, and
 * `host` renders neither because the host's own banner carries the action.
 *
 * The freestanding `existing` span is gone. It printed "the project already
 * exists, so there is nothing to create" above an ADOPT door's own real action
 * (adopt always has an existing project), i.e. a create-specific sentence was
 * wrong for the one workflow that always carried it. The truthful place for that
 * sentence is the `nothing` outcome, which only the workflows with nothing to do
 * reach.
 *
 * `children` is the door's own controls (the archive entry picker), rendered
 * after the facts and before the action, inside the same group.
 *
 * `actionFirst` is the ORDER of the door's one action: the default renders it
 * after the whole narration, and only the bundle detail door asks for its action
 * above the plan it approves - the words stay `operationView`'s either way.
 */

type Props = {
  plan: OperationPlan;
  /** The plan's outcome: an action to press, the reason there is nothing to
   *  press, or `host` when the host owns the one action. */
  action: ReviewAction;
  busy: boolean;
  onConfirm: () => void;
  /** The door's attribute namespace: "split" yields data-split-* etc. */
  dataPrefix: string;
  /** Extra controls the door owns (the archive entry picker). Rendered after the
   *  facts and before the action, inside the group. */
  children?: React.ReactNode;
  /** The bundle door's order only: the row's one action sits ABOVE the plan
   *  narration it approves. Measured, the archive row's primary landed at y=1419
   *  with ~650px of narration below the facts - under the fold of a 900px
   *  viewport, so the one thing the operator came to press was out of sight.
   *  Default `false`, so no other door moves. */
  actionFirst?: boolean;
};

/** The census is printed in the order the scan walks the roles, so two workflows
 *  never disagree about where a count sits. A role outside this list (a newer
 *  server's) has no line here - the client writes no words for it. */
const ROLE_ORDER = ["model", "image", "text", "archive", "other"];

/**
 * The machine word for each count `reviewFacts` prints, in the same order and
 * under the same conditions. `reviewFacts` owns WHICH lines exist; this owns
 * what each one is CALLED, so the two condition lists are deliberately adjacent:
 * a fact added to one without the other would mislabel every line after it.
 */
function factKinds(review: Review): string[] {
  const kinds: string[] = [];
  if (review.members > 0) kinds.push("files");
  if (review.groups.length > 0) kinds.push("groups");
  if (review.moves > 0) kinds.push("moves");
  if (review.projects.length > 0) kinds.push("projects");
  if (review.adopts > 0) kinds.push("adopts");
  if (review.deletes > 0) kinds.push("deletions");
  if ((review.existing_project_name ?? "").trim()) kinds.push("existing");
  return kinds;
}

/** One role's line: the count and the noun a human would use. The text role is
 *  a DOCUMENT to a reader, and every other role takes a plain plural. */
function roleLine(role: string, count: number): string {
  const noun = role === "text" ? "document" : role;
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export default function OperationReview(props: Props): React.ReactElement {
  const { plan, action, busy, onConfirm, dataPrefix, children, actionFirst } = props;
  const review = plan.review;

  // The door's attribute namespace, built once: every tag below is mechanical.
  const flag = (name: string): Record<string, string> => ({ [`data-${dataPrefix}-${name}`]: "true" });
  const flagged = (name: string, value: string): Record<string, string> => ({
    [`data-${dataPrefix}-${name}`]: value,
  });

  const kinds = factKinds(review);
  const facts = reviewFacts(review).map((text, index) => ({
    kind: kinds[index] ?? "count",
    text,
  }));
  const byRole = review.by_role ?? {};
  const roles = ROLE_ORDER.filter(role => (byRole[role] ?? 0) > 0);
  const coverLine = extractCoverLine(review.cover);
  // The placement half, when the review carries one: the sentence is the
  // server's, rendered verbatim above the counts it summarises. A review from an
  // older API has no placement, and prints no line rather than an empty one.
  const placement = review.placement;
  const placementSentence = (placement?.sentence ?? "").trim();

  // Hoisted so the ONE outcome renders in exactly one place, whichever order the
  // door asks for: a second copy would be a second confirm over one plan.
  function outcomeSlot(): React.ReactElement | null {
    switch (action.kind) {
      case "action":
        return (
          <div className="review-detail-actions">
            <button
              type="button"
              className="text-xs px-2.5 py-1.5 rounded-md bg-accent disabled:opacity-60"
              {...flag("action-button")}
              disabled={busy}
              onClick={onConfirm}
            >
              {action.label}
            </button>
          </div>
        );
      case "nothing":
        return <NoActionReason outcome={action} dataPrefix={dataPrefix} />;
      case "host":
        // The host's own banner carries the action; this surface describes only.
        return null;
    }
  }
  const actionSlot = outcomeSlot();
  // The rebuild's own sentence sits immediately above the one confirm in
  // whichever order the door asked for: it is what the operator reads before
  // pressing, and it is the SERVER's sentence verbatim - recomposing it from the
  // counts beside it would let the promise and the plan drift.
  const rebuildSentence = (review.rebuild?.sentence ?? "").trim();
  const confirmSlot = (
    <>
      {rebuildSentence !== "" && (
        <p className="review-detail-reason" {...flag("rebuild-sentence")}>
          {rebuildSentence}
        </p>
      )}
      {actionSlot}
    </>
  );

  return (
    <div
      className="review-detail-facts"
      role="group"
      aria-label={`${workflowLabel(plan.workflow)} review`}
      {...flag("plan")}
    >
      {actionFirst === true && confirmSlot}

      <h3 className="text-sm font-semibold">What will happen</h3>
      <ul className="flex flex-col gap-1">
        {planSteps(plan).map((summary, index) => (
          <li key={index} {...flag("step-summary")}>
            {summary}
          </li>
        ))}
      </ul>

      {/* A library scan measures no counts at plan time, so an empty fact list
          is honest and the container disappears with it. */}
      {placementSentence !== "" && (
        <p className="review-detail-reason" {...flag("placement-sentence")}>
          {placementSentence}
        </p>
      )}

      {facts.length > 0 && (
        <div className="flex flex-wrap gap-2" {...flag("facts")}>
          {facts.map(fact => (
            <span key={fact.kind} {...flagged("fact", fact.kind)} {...flag("fact-text")}>
              {fact.text}
            </span>
          ))}
        </div>
      )}

      {/* Renders both the rows REFUSED for an unconfirmed maker (the row would
          move under a name nobody confirmed, so it stays put) and the rows
          LIFTED TO THE TOP LEVEL out of the import area (the move happens, and
          the server's note says how to file it under the maker later). The door
          that confirms the maker is the SERVER's, so its href is rendered rather
          than guessed. An older API sends no disposition, which reads as the
          refused branch. */}
      {(placement?.unconfirmed ?? []).map(entry => (
        <p
          key={`${entry.path}-${entry.name}-${entry.disposition ?? "refused"}`}
          className="review-detail-reason"
          {...flag("placement-unconfirmed")}
        >
          {entry.disposition === "top-level" ? (
            <>
              {`"${entry.path}" moves to the top level - ${entry.note ?? ""} `}
              <a href={entry.href}>confirm the maker</a>
            </>
          ) : (
            <>
              {`"${entry.path}" would be moved under "${entry.name}", whose maker is not confirmed - `}
              <a href={entry.href}>confirm the maker first</a>
            </>
          )}
        </p>
      ))}

      {review.move_list.length > 0 && (
        <ul className="flex flex-col gap-1">
          {review.move_list.map((move, index) => (
            <li
              key={`${index}-${move.source}-${move.target}`}
              {...flag("move")}
              {...flagged("action", move.action)}
            >
              <span className="font-mono">{operationMoveLine(move)}</span>{" "}
              <span className="text-muted">{operationActionLabel(move.action)}</span>
            </li>
          ))}
        </ul>
      )}

      {review.projects.length > 0 && (
        <ul className="flex flex-col gap-1">
          {review.projects.map(project => (
            <li key={project.root} {...flag("project")} {...flagged("root", project.root)}>
              {projectLine(project)}
            </li>
          ))}
        </ul>
      )}

      {review.groups.length > 0 && (
        <ul className="flex flex-col gap-1">
          {review.groups.map(group => (
            <li key={group.name} {...flag("group")} {...flagged("group-name", group.name)}>
              {extractGroupLine(group)}
            </li>
          ))}
        </ul>
      )}

      {/* The census, zeros skipped: they exist so the server's sum is checkable,
          not so every page prints five. A review from a server that predates the
          census renders none. */}
      {roles.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {roles.map(role => {
            const count = byRole[role] ?? 0;
            return (
              <span
                key={role}
                {...flagged("role", role)}
                {...flagged("count", String(count))}
              >
                {roleLine(role, count)}
              </span>
            );
          })}
        </div>
      )}

      {coverLine !== null && (
        <span {...flag("cover")}>
          {coverLine}
        </span>
      )}

      {children}

      <h3 className="text-sm font-semibold">What is excluded</h3>
      {/* An empty list is stated, never omitted: a missing list and an empty one
          must not read the same. */}
      {review.excluded.length === 0 ? (
        <span {...flag("nothing-excluded")}>
          Nothing is excluded
        </span>
      ) : (
        // One span per GROUP, never one per path: identical reasons are one
        // counted line, and the group's members are reachable through the
        // span's paths attribute rather than through a list in the sentence.
        review.excluded.map(entry => (
          <span
            key={entry.path}
            className="review-detail-reason"
            {...flag("excluded")}
            {...flagged("excluded-paths", (entry.paths ?? [entry.path]).join(" "))}
          >
            {excludedLine(entry)}
          </span>
        ))
      )}

      {actionFirst !== true && confirmSlot}
    </div>
  );
}
