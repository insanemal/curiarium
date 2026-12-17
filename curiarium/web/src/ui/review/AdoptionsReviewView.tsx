import { useState, type ReactElement } from "react";
import { FilePlus2 } from "lucide-react";

import type { AdoptionRow } from "../../lib/api/projects";
import { projectHref } from "../../lib/route";
import Link from "../Link";
import Button from "../primitives/Button";
import Checkbox from "../primitives/Checkbox";
import Empty from "../primitives/Empty";
import AdoptBatchDialog, { type AdoptTarget } from "./AdoptBatchDialog";
import ReviewQueueView from "./ReviewQueueView";
import {
  adoptDoorLabel,
  adoptionFileSummary,
  bulkAdoptLabel,
  unreadableFootnote,
} from "./adoptionRows";
import { describeQueueCount } from "./useReviewCounts";
import type { AdoptionQueueState } from "./useAdoptionQueue";

type Props = {
  state: AdoptionQueueState;
  /** Contribute and above: the adopt door, the row checkboxes, the bulk bar and
   *  the dialog are all writes, so a viewer reads the rows only. */
  canContribute: boolean;
  /** Refresh the queue once a queued adopt completes (forwarded to the dialog). */
  onChanged: () => void;
};

/** One project's row as an adopt target for the batch dialog. */
function targetOf(row: AdoptionRow): AdoptTarget {
  return { projectId: row.project_id, name: row.name, count: row.count };
}

/**
 * The Files-not-in-their-project review queue: one row per project whose own
 * folder holds files that are not part of it.
 *
 * It is a READ surface with ONE door per row and one bulk door, both opening
 * `AdoptBatchDialog`, which runs the same adopt plan the project page shows -
 * one project at a time, because a plan cannot cover two. Nothing is added
 * until that dialog's plan is confirmed.
 *
 * A viewer reads the rows, the counts, the sample files and the unreadable
 * footnote. Every write - the row checkbox, the select-all control, the adopt
 * door, the bulk bar and the dialog - is contributor-only.
 */
export default function AdoptionsReviewView({
  state,
  canContribute,
  onChanged,
}: Props): ReactElement {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<AdoptTarget[] | null>(null);

  const queue = state.queue;
  const rows = queue === null ? [] : queue.rows;
  const count = queue === null ? null : queue.counts.files;
  const footnote = queue === null ? null : unreadableFootnote(queue.counts.unreadable);

  // The tick set is PRUNED against the rows on screen every render, so a
  // refresh that drops a project drops its tick with it.
  const tickedRows = rows.filter(row => ticked.has(row.project_id));
  const pruned = new Set(tickedRows.map(row => row.project_id));
  const allTicked = rows.length > 0 && tickedRows.length === rows.length;
  const someTicked = tickedRows.length > 0 && !allTicked;

  function toggle(projectId: string): void {
    setTicked(previous => {
      const next = new Set(previous);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  }

  function toggleAll(): void {
    setTicked(allTicked ? new Set() : new Set(rows.map(row => row.project_id)));
  }

  let body: ReactElement;
  if (queue === null) {
    if (state.error !== null) {
      body = (
        <div className="review-error" role="alert">
          <p>{state.error}</p>
          <Button variant="secondary" onClick={() => void state.refresh()}>
            Try again
          </Button>
        </div>
      );
    } else {
      body = (
        <p className="review-loading" aria-busy="true">
          Reading the files waiting to be adopted…
        </p>
      );
    }
  } else if (rows.length === 0) {
    body = (
      <Empty icon={FilePlus2} title="No files waiting to be adopted">
        <p>Each project's own folder holds only files already in that project.</p>
      </Empty>
    );
  } else {
    body = (
      <ul className="review-list adoption-rows">
        {rows.map(row => (
          <li key={row.project_id} data-adoption-row={row.project_id}>
            {canContribute && (
              <Checkbox
                ariaLabel={`Select ${row.name}`}
                checked={pruned.has(row.project_id)}
                onChange={() => toggle(row.project_id)}
                data-adoption-select={row.project_id}
              />
            )}
            <Link to={projectHref(row.project_id)}>{row.name}</Link>
            <span data-adoption-count={row.project_id}>{row.count}</span>
            <ul className="list-none">
              {row.sample.map(file => (
                <li key={file}>
                  <code>{file}</code>
                </li>
              ))}
            </ul>
            {canContribute && (
              <Button
                variant="secondary"
                data-adoption-door={row.project_id}
                onClick={() => setDialog([targetOf(row)])}
              >
                {adoptDoorLabel(row.count)}
              </Button>
            )}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <ReviewQueueView
      title="Files not in their project"
      explanation="Every project with files in its own folder that are not part of it. Each row opens the same adopt plan the project page shows, and nothing is added until it is confirmed. The plan re-checks before it adds anything and can still refuse the project, for example while a scan is running or when a file on disk is not registered in the library."
      count={count}
      countTitle={describeQueueCount("adoptions", count)}
      refreshing={state.refreshing}
      lastRefreshedAt={state.lastRefreshedAt}
      onRefresh={() => void state.refresh()}
      meta={
        queue === null ? undefined : (
          <span data-adoption-counts>{adoptionFileSummary(queue.counts.files)}</span>
        )
      }
      notices={
        state.error !== null && queue !== null ? (
          <p className="review-notice" role="status" data-adoption-stale>
            Could not refresh this list. The rows below are the last ones read.
          </p>
        ) : undefined
      }
    >
      {footnote !== null && (
        <p className="review-note" data-adoption-unreadable>
          {footnote}
        </p>
      )}
      {canContribute && rows.length > 0 && (
        <div className="review-select-all adoption-select-all">
          <Checkbox
            label="Select all shown"
            checked={allTicked}
            indeterminate={someTicked}
            onChange={toggleAll}
          />
        </div>
      )}
      {body}
      {canContribute && tickedRows.length > 0 && (
        <div className="review-bulk adoption-bulk" role="group" aria-label="Add files">
          <Button
            variant="primary"
            data-adoption-bulk
            onClick={() => setDialog(tickedRows.map(targetOf))}
          >
            {bulkAdoptLabel(tickedRows.length)}
          </Button>
        </div>
      )}
      {/* The dialog is the queue's LAST child, outside every action slot. */}
      {dialog !== null && canContribute && (
        <AdoptBatchDialog
          targets={dialog}
          canContribute={canContribute}
          onChanged={onChanged}
          onClose={() => setDialog(null)}
        />
      )}
    </ReviewQueueView>
  );
}
