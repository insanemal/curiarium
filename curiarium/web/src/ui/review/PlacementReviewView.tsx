import { useState, type ReactElement } from "react";
import { FolderInput } from "lucide-react";

import type { PlacementCounts, PlacementRow } from "../../lib/api/projects";
import { projectHref } from "../../lib/route";
import Link from "../Link";
import PlaceDialog from "../projects/PlaceDialog";
import Button from "../primitives/Button";
import Checkbox from "../primitives/Checkbox";
import Empty from "../primitives/Empty";
import ReviewQueueView from "./ReviewQueueView";
import {
  blockedSentence,
  bulkMoveLabel,
  confirmMakerLabel,
  moveLabel,
  placementEmptyWhy,
  selectAllState,
  tickedPaths,
  type PlacementEmpty,
} from "./placementRows";
import { describeQueueCount } from "./useReviewCounts";
import type { PlacementQueueState } from "./usePlacementQueue";

type Props = {
  state: PlacementQueueState;
  /** Contribute and above: the move door, the row checkboxes, the bulk bar and
   *  the dialog are all writes, so a viewer gets the rows and their sentences
   *  with no control at all. */
  canContribute: boolean;
  /** Refresh the queue once a queued move completes (forwarded to the dialog). */
  onChanged: () => void;
  /**
   * Accepted for the shell's symmetry with the other queues; nothing here has
   * its own 401 handling to forward - `usePlacementQueue` owns the read's
   * session expiry and the shell signs the operator out from there.
   */
  onUnauthorized?: () => void;
};

/** The two empty answers the queue may give, and the words each one owns. */
function emptyCopy(why: PlacementEmpty): { title: string; sentence: string } {
  if (why === "never-measured") {
    return {
      title: "No placement evidence yet",
      sentence:
        "Nothing has been measured yet. Run a library scan to record where each project belongs.",
    };
  }
  return {
    title: "Nothing to move",
    sentence: "Every project measured is already where it belongs.",
  };
}

/**
 * The counts beside the pill, so the number reads honestly: the queue's own
 * `moves` is only one bucket, and the reader has to see how many roots are
 * already in place, how many an unconfirmed maker blocks, and how many have no
 * measurement behind them at all.
 */
function countsLine(counts: PlacementCounts): string {
  const parts = [`${counts.in_place} already in place`, `${counts.blocked} blocked`];
  if (counts.never_measured > 0) parts.push(`${counts.never_measured} not measured yet`);
  if (counts.not_candidate > 0) parts.push(`${counts.not_candidate} not a candidate`);
  if (counts.unreadable > 0) parts.push(`${counts.unreadable} unreadable`);
  return parts.join(" \u00b7 ");
}

/**
 * The Projects-to-move review queue: one row per cached folder placement would
 * move, or would move if an unconfirmed maker were confirmed.
 *
 * It is a READ surface with ONE door per row and one bulk door: both open the
 * same `PlaceDialog` the Projects page uses, so the plan the operator reviews
 * here and the plan the Projects page shows cannot drift. Nothing moves until
 * that dialog's plan is confirmed - this view only reads the cache.
 *
 * A viewer reads the rows, the names and the sentences. Every write - the row
 * checkbox, the select-all control, the move door, the bulk bar, the dialog and
 * the maker link - is contributor-only, because a control that can only be
 * refused is worse than no control at all.
 */
export default function PlacementReviewView({
  state,
  canContribute,
  onChanged,
}: Props): ReactElement {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<{ paths: string[] } | null>(null);

  const queue = state.queue;
  const rows = queue === null ? [] : queue.rows;
  const importArea = queue === null ? "" : queue.import_area;
  const count = queue === null ? null : queue.counts.moves;
  // Only a row that offers a move may be ticked: a blocked row has no checkbox,
  // and a bulk move must never carry a path the server would refuse.
  const tickable = rows.filter(row => row.blocked === null);

  // The tick set is PRUNED against the rows on screen every render, so a
  // refresh that drops a row drops its tick with it: a bulk move can never
  // carry a path the operator can no longer read.
  const prunedPaths = tickedPaths(tickable, ticked);
  const pruned = new Set(prunedPaths);
  const selectAll = selectAllState(tickable, ticked);

  function toggle(path: string): void {
    setTicked(previous => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function toggleAll(): void {
    setTicked(selectAll === "all" ? new Set() : new Set(tickable.map(row => row.path)));
  }

  let body: ReactElement | null = null;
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
          Reading the projects to move…
        </p>
      );
    }
  } else if (rows.length === 0) {
    const copy = emptyCopy(placementEmptyWhy(queue.counts));
    body = (
      <Empty icon={FolderInput} title={copy.title}>
        <p>{copy.sentence}</p>
      </Empty>
    );
  } else {
    body = (
      <ul className="review-list placement-rows">
        {rows.map(row => (
          <li key={row.path} data-placement-row={row.path}>
            {canContribute && row.blocked === null && (
              <Checkbox
                ariaLabel={`Select ${row.name}`}
                checked={pruned.has(row.path)}
                onChange={() => toggle(row.path)}
                data-placement-select={row.path}
              />
            )}
            <RowName row={row} />
            <RowOutcome
              row={row}
              canContribute={canContribute}
              importArea={importArea}
              onOpen={() => setDialog({ paths: [row.path] })}
            />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <ReviewQueueView
      title="Projects to move"
      explanation="Every project placement would move and the folder it would move to. Each row opens the same move plan the Projects page uses, and nothing moves until it is confirmed. The plan re-checks every pair before it moves anything and can still refuse a row, for example a destination already taken or a folder inside another project."
      count={count}
      countTitle={describeQueueCount("placement", count)}
      refreshing={state.refreshing}
      lastRefreshedAt={state.lastRefreshedAt}
      onRefresh={() => void state.refresh()}
      meta={
        queue === null ? undefined : (
          <span data-placement-counts>{countsLine(queue.counts)}</span>
        )
      }
      notices={
        state.error !== null && queue !== null ? (
          <p className="review-notice" role="status" data-placement-stale>
            Could not refresh this list. The rows below are the last ones read.
          </p>
        ) : undefined
      }
    >
      {canContribute && rows.length > 0 && (
        <div className="review-select-all placement-select-all">
          <Checkbox
            label="Select all shown"
            checked={selectAll === "all"}
            indeterminate={selectAll === "some"}
            onChange={toggleAll}
          />
        </div>
      )}
      {body}
      {canContribute && prunedPaths.length > 0 && (
        <div className="review-bulk placement-bulk" role="group" aria-label="Move projects">
          <Button
            variant="primary"
            data-placement-bulk
            onClick={() => setDialog({ paths: prunedPaths })}
          >
            {bulkMoveLabel(prunedPaths.length)}
          </Button>
        </div>
      )}
      {/* The dialog is the queue's LAST child, outside every action slot: a
          plan's narration inside the header's flex row measured the queue head
          226 px tall (Mf-6olg). */}
      {dialog !== null && canContribute && (
        <PlaceDialog
          target=""
          paths={dialog.paths}
          canContribute={canContribute}
          onChanged={onChanged}
          onClose={() => setDialog(null)}
        />
      )}
    </ReviewQueueView>
  );
}

/** The row's name: a link when a project owns the folder, else plain text. */
function RowName({ row }: { row: PlacementRow }): ReactElement {
  if (row.project_id !== null) {
    return <Link to={projectHref(row.project_id)}>{row.name}</Link>;
  }
  return <span>{row.name}</span>;
}

/**
 * What the row offers, in the one form its role and its blocker allow: a move
 * door, a plain outcome for a viewer, or the blocked sentence with (for a
 * contributor) the one link that unblocks it.
 */
function RowOutcome({
  row,
  canContribute,
  importArea,
  onOpen,
}: {
  row: PlacementRow;
  canContribute: boolean;
  importArea: string;
  onOpen: () => void;
}): ReactElement {
  if (row.blocked === null) {
    if (canContribute) {
      return (
        <Button variant="secondary" data-placement-door={row.path} onClick={onOpen}>
          {moveLabel(row, importArea)}
        </Button>
      );
    }
    return <span data-placement-outcome={row.path}>{moveLabel(row, importArea)}</span>;
  }
  return (
    <>
      <span data-placement-blocked={row.path}>{blockedSentence(row)}</span>
      {canContribute && (
        <Link to={row.blocked.href} data-placement-confirm={row.path}>
          {confirmMakerLabel(row.blocked.maker)}
        </Link>
      )}
    </>
  );
}
