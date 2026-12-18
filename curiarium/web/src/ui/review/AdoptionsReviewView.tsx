import {
  Fragment,
  useMemo,
  useState,
  type ReactElement,
  type RefObject,
  type TableHTMLAttributes,
} from "react";
import { FilePlus2 } from "lucide-react";

import type { AdoptionRow } from "../../lib/api/projects";
import { projectHref } from "../../lib/route";
import Link from "../Link";
import VirtualTable, { type VirtualTableColumn } from "../asset-grid/VirtualTable";
import Button from "../primitives/Button";
import Checkbox from "../primitives/Checkbox";
import Empty from "../primitives/Empty";
import { useVirtualRows } from "../useVirtualRows";
import AdoptBatchDialog, { type AdoptTarget } from "./AdoptBatchDialog";
import ReviewQueueView from "./ReviewQueueView";
import {
  adoptDoorLabel,
  adoptionFileSummary,
  bulkAdoptLabel,
  sortAdoptionRows,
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
  /** The app's `<main>`, so the list virtualises against the real scroller. */
  scrollElementRef?: RefObject<HTMLElement | null>;
};

/** One project's row as an adopt target for the batch dialog. */
function targetOf(row: AdoptionRow): AdoptTarget {
  return { projectId: row.project_id, name: row.name, count: row.count };
}

/** A queue that has not answered yet has no rows: one stable array, so the
 *  sort's memo is not rebuilt on every render of an empty queue. */
const NO_ROWS: readonly AdoptionRow[] = [];

/**
 * The Files-not-in-their-project review queue: one row per project whose own
 * folder holds files that are not part of it.
 *
 * It is a READ surface with ONE door per row and one bulk door, both opening
 * `AdoptBatchDialog`, which runs the same adopt plan the project page shows. An
 * adopt plan covers one project, so a row's door plans that one project and the
 * bulk door lists every ticked project and submits one adopt per project from a
 * single confirm. Nothing is added until that dialog's plans are confirmed.
 *
 * The rows are the shared `VirtualTable`'s native table: the sort by Project is
 * render-only, and every tick, the batch payload and the dialog stay in the
 * queue's own row order.
 *
 * A viewer reads the rows, the counts, the sample files and the unreadable
 * footnote. Every write - the row checkbox, the select-all control, the adopt
 * door, the bulk bar and the dialog - is contributor-only.
 */
export default function AdoptionsReviewView({
  state,
  canContribute,
  onChanged,
  scrollElementRef,
}: Props): ReactElement {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<AdoptTarget[] | null>(null);
  // `null` is the queue's own row order: nothing is sorted until the header is
  // asked, so the batch walks the server's order until a reader changes it.
  const [sortDir, setSortDir] = useState<"asc" | "desc" | null>(null);

  const queue = state.queue;
  const rows = queue === null ? NO_ROWS : queue.rows;
  const count = queue === null ? null : queue.counts.files;
  const footnote = queue === null ? null : unreadableFootnote(queue.counts.unreadable);

  // The tick set is PRUNED against the rows on screen every render, so a
  // refresh that drops a project drops its tick with it. Everything here reads
  // the UNSORTED rows, so a sorted table still walks the queue's own order.
  const tickedRows = rows.filter(row => ticked.has(row.project_id));
  const pruned = new Set(tickedRows.map(row => row.project_id));
  const allTicked = rows.length > 0 && tickedRows.length === rows.length;
  const someTicked = tickedRows.length > 0 && !allTicked;

  const sortedRows = useMemo(
    () => (sortDir === null ? rows : sortAdoptionRows(rows, sortDir)),
    [rows, sortDir],
  );
  const virtualItems = useMemo(
    () => sortedRows.map(row => ({ id: row.project_id })),
    [sortedRows],
  );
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
            checked={allTicked}
            indeterminate={someTicked}
            onChange={toggleAll}
          />
        ) : null,
    },
    { key: "project", label: "Project", className: "col-project", sortKey: "name" },
    { key: "files", label: "Files", className: "col-files" },
    { key: "action", label: "Action", className: "col-action" },
  ];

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
    // The DOM keeps its own marker so this table is distinguishable from the
    // other queues' and the Library's.
    const tableProps = { "data-adoption-table": true } as TableHTMLAttributes<HTMLTableElement>;
    body = (
      <div className="review-list">
        <VirtualTable
          virtual={virtual}
          rows={painted}
          rowKey={row => row.project_id}
          columns={columns}
          cellCount={4}
          colWidths={["36px", "28%", "auto", "172px"]}
          tableProps={tableProps}
          ariaLabel="Files not in their project"
          sort={{
            key: sortDir === null ? "" : "name",
            dir: sortDir ?? "asc",
            onSort: () => setSortDir(previous => (previous === "asc" ? "desc" : "asc")),
          }}
          renderRow={(row, rowIndex, rowRef) => {
            const sampleTitle = row.sample.join(" \u00b7 ");
            return (
              <tr
                ref={rowRef}
                data-row-index={rowIndex}
                data-adoption-row={row.project_id}
                className={pruned.has(row.project_id) ? "is-selected" : undefined}
                title={`${row.name} \u00b7 ${sampleTitle}`}
              >
                <td className="fit">
                  {canContribute && (
                    <Checkbox
                      ariaLabel={`Select ${row.name}`}
                      checked={pruned.has(row.project_id)}
                      onChange={() => toggle(row.project_id)}
                      data-adoption-select={row.project_id}
                    />
                  )}
                </td>
                <td className="col-project">
                  <div className="namecell">
                    <Link
                      to={projectHref(row.project_id)}
                      className="n"
                      title={row.name}
                    >
                      {row.name}
                    </Link>
                  </div>
                </td>
                {/* One line instead of the old nested `<ul>`: the count, then the
                    sample paths joined by a middle dot as separate `<code>`
                    nodes, with the whole sentence in the cell's `title` so a
                    clipped narrow cell still reads. */}
                <td className="col-files" title={sampleTitle}>
                  <div className="namecell">
                    <span className="num" data-adoption-count={row.project_id}>
                      {row.count}
                    </span>
                    <span className="n" title={sampleTitle}>
                      {row.sample.map((file, index) => (
                        <Fragment key={file}>
                          {index > 0 ? " \u00b7 " : ""}
                          <code>{file}</code>
                        </Fragment>
                      ))}
                    </span>
                  </div>
                </td>
                <td className="col-action">
                  {canContribute && (
                    <Button
                      variant="secondary"
                      data-adoption-door={row.project_id}
                      title={adoptDoorLabel(row.count)}
                      onClick={() => setDialog([targetOf(row)])}
                    >
                      {adoptDoorLabel(row.count)}
                    </Button>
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
      {body}
      {canContribute && tickedRows.length > 0 && (
        <div className="review-bulk" role="group" aria-label="Add files">
          <Button
            variant="primary"
            data-adoption-bulk
            onClick={() => setDialog(tickedRows.map(targetOf))}
          >
            {bulkAdoptLabel(tickedRows.length)}
          </Button>
          <span className="review-selection" aria-live="polite">
            {`${tickedRows.length} selected`}
          </span>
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
