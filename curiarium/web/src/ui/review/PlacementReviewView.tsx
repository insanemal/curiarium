import { useMemo, useState, type ReactElement, type RefObject, type TableHTMLAttributes } from "react";
import { FolderInput } from "lucide-react";

import type { PlacementCounts, PlacementRow } from "../../lib/api/projects";
import { projectHref } from "../../lib/route";
import Link from "../Link";
import PlaceDialog from "../projects/PlaceDialog";
import VirtualTable, { type VirtualTableColumn } from "../asset-grid/VirtualTable";
import Button from "../primitives/Button";
import Checkbox from "../primitives/Checkbox";
import Empty from "../primitives/Empty";
import { useVirtualRows } from "../useVirtualRows";
import ReviewQueueView from "./ReviewQueueView";
import {
  blockedSentence,
  bulkMoveLabel,
  confirmMakerLabel,
  moveLabel,
  placementEmptyWhy,
  selectAllState,
  sortPlacementRows,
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
  /** The app's `<main>`, so the list virtualises against the real scroller. */
  scrollElementRef?: RefObject<HTMLElement | null>;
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

/** The en dash a cell reads when the row has no destination or no rule. */
const DASH = "\u2013";

/** A queue that has not answered yet has no rows: one stable array, so the
 *  sort's memo is not rebuilt on every render of an empty queue. */
const NO_ROWS: readonly PlacementRow[] = [];

/**
 * The row's own tooltip: the name, where it would go (or why it cannot) and the
 * rule that decided it. The Rule column is hidden at 768px, so the row has to
 * carry that sentence itself or a phone loses it.
 */
function rowTitle(row: PlacementRow, importArea: string): string {
  const outcome =
    row.blocked === null ? moveLabel(row, importArea) : blockedSentence(row);
  return `${row.name} \u00b7 ${outcome} \u00b7 Rule: ${row.rule ?? DASH}`;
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
 * The rows are the shared `VirtualTable`'s native table: the sort by Project is
 * render-only, and every tick, the bulk payload and the dialog stay in the
 * queue's own row order.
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
  scrollElementRef,
}: Props): ReactElement {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<{ paths: string[] } | null>(null);
  // `null` is the queue's own row order: nothing is sorted until the header is
  // asked, so the list a reader opens the queue on is the server's order.
  const [sortDir, setSortDir] = useState<"asc" | "desc" | null>(null);

  const queue = state.queue;
  const rows = queue === null ? NO_ROWS : queue.rows;
  const importArea = queue === null ? "" : queue.import_area;
  const count = queue === null ? null : queue.counts.moves;
  // Only a row that offers a move may be ticked: a blocked row has no checkbox,
  // and a bulk move must never carry a path the server would refuse.
  const tickable = rows.filter(row => row.blocked === null);

  // The tick set is PRUNED against the rows on screen every render, so a
  // refresh that drops a row drops its tick with it: a bulk move can never
  // carry a path the operator can no longer read. Everything here reads the
  // UNSORTED rows, so a sorted table still sends the queue's own order.
  const prunedPaths = tickedPaths(tickable, ticked);
  const pruned = new Set(prunedPaths);
  const selectAll = selectAllState(tickable, ticked);

  const sortedRows = useMemo(
    () => (sortDir === null ? rows : sortPlacementRows(rows, sortDir)),
    [rows, sortDir],
  );
  const virtualItems = useMemo(() => sortedRows.map(row => ({ id: row.path })), [sortedRows]);
  const virtual = useVirtualRows({
    scrollElementRef,
    items: virtualItems,
    cols: 1,
    mode: "list",
  });
  const painted = sortedRows.slice(virtual.startRow, virtual.endRow + 1);

  const columns: readonly VirtualTableColumn[] = [
    {
      key: "select",
      className: "fit",
      label:
        canContribute && rows.length > 0 ? (
          <Checkbox
            ariaLabel="Select all shown"
            checked={selectAll === "all"}
            indeterminate={selectAll === "some"}
            onChange={toggleAll}
          />
        ) : null,
    },
    { key: "project", label: "Project", className: "col-project", sortKey: "name" },
    { key: "moves", label: "Moves to", className: "col-moves" },
    { key: "rule", label: "Rule", className: "fit col-rule" },
    { key: "action", label: "Action", className: "col-action" },
  ];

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
    // The DOM keeps its own marker so this table is distinguishable from the
    // other queues' and the Library's.
    const tableProps = { "data-placement-table": true } as TableHTMLAttributes<HTMLTableElement>;
    body = (
      <div className="review-list">
        <VirtualTable
          virtual={virtual}
          rows={painted}
          rowKey={row => row.path}
          columns={columns}
          cellCount={5}
          colWidths={["36px", "22%", "auto", "104px", "190px"]}
          tableProps={tableProps}
          ariaLabel="Projects to move"
          sort={{
            key: sortDir === null ? "" : "name",
            dir: sortDir ?? "asc",
            onSort: () => setSortDir(previous => (previous === "asc" ? "desc" : "asc")),
          }}
          renderRow={(row, rowIndex, rowRef) => {
            const blocked = row.blocked;
            const ruleText = row.rule ?? DASH;
            // A blocked row's Moves-to cell holds its refusal, not a destination,
            // so the cell's tooltip is the same sentence the cell prints.
            const movesTitle = blocked === null ? row.proposed ?? DASH : blockedSentence(row);
            return (
              <tr
                ref={rowRef}
                data-row-index={rowIndex}
                data-placement-row={row.path}
                className={pruned.has(row.path) ? "is-selected" : undefined}
                title={rowTitle(row, importArea)}
              >
                <td className="fit">
                  {canContribute && blocked === null && (
                    <Checkbox
                      ariaLabel={`Select ${row.name}`}
                      checked={pruned.has(row.path)}
                      onChange={() => toggle(row.path)}
                      data-placement-select={row.path}
                    />
                  )}
                </td>
                <td className="col-project">
                  <div className="namecell">
                    {row.project_id !== null ? (
                      <Link
                        to={projectHref(row.project_id)}
                        className="n"
                        title={row.name}
                      >
                        {row.name}
                      </Link>
                    ) : (
                      <span className="n" title={row.name}>
                        {row.name}
                      </span>
                    )}
                  </div>
                </td>
                <td className="col-moves" title={movesTitle}>
                  {blocked === null ? (
                    row.proposed ?? DASH
                  ) : (
                    <span data-placement-blocked={row.path}>{blockedSentence(row)}</span>
                  )}
                </td>
                <td className="fit col-rule" title={ruleText}>
                  {ruleText}
                </td>
                <td className="col-action">
                  {blocked === null ? (
                    canContribute ? (
                      <Button
                        variant="secondary"
                        data-placement-door={row.path}
                        title={moveLabel(row, importArea)}
                        onClick={() => setDialog({ paths: [row.path] })}
                      >
                        {moveLabel(row, importArea)}
                      </Button>
                    ) : (
                      <span
                        data-placement-outcome={row.path}
                        title={moveLabel(row, importArea)}
                      >
                        {moveLabel(row, importArea)}
                      </span>
                    )
                  ) : (
                    canContribute && (
                      <Link
                        to={blocked.href}
                        data-placement-confirm={row.path}
                        title={confirmMakerLabel(blocked.maker)}
                      >
                        {confirmMakerLabel(blocked.maker)}
                      </Link>
                    )
                  )}
                </td>
              </tr>
            );
          }}
        />
      </div>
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
      {body}
      {canContribute && prunedPaths.length > 0 && (
        <div className="review-bulk" role="group" aria-label="Move projects">
          <Button
            variant="primary"
            data-placement-bulk
            onClick={() => setDialog({ paths: prunedPaths })}
          >
            {bulkMoveLabel(prunedPaths.length)}
          </Button>
          <span className="review-selection" aria-live="polite">
            {`${prunedPaths.length} selected`}
          </span>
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
