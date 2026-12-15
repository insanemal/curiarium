import React from "react";

// Imported from the domain module, not the `../../lib/api` barrel: several
// suites replace that barrel with a fixed object, so a named import from it
// would come back `undefined` there (`useBundleDetect.ts` documents the same
// rule).
import {
  acknowledgeOperation,
  acknowledgeOperations,
  cancelOperation,
  unacknowledgeOperation,
  undoOperation,
} from "../../lib/api/operations";
import { UnauthorizedError } from "../../lib/api/http";
import Banner from "../primitives/Banner";
import Button from "../primitives/Button";
import Chip from "../primitives/Chip";
import Select from "../primitives/Select";
import ReviewQueueView, { formatClock } from "../review/ReviewQueueView";
import { describeQueueCount } from "../review/useReviewCounts";
import OperationsTable from "./OperationsTable";
import {
  canAcknowledge,
  emptyQueueLine,
  OPERATION_WORKFLOWS,
  queueSummary,
  statusLabel,
  workflowLabel,
  type QueueRow,
} from "./operationView";
import type { OperationsQueueState } from "./useOperationsQueue";

/**
 * The operations queue's shell: the header, the labelled filters, the page's
 * states and the writes. The table itself is `OperationsTable`, so this file
 * words no cell and owns no row markup.
 *
 * The queue hook owns the reads and the poll; this component owns the selection
 * (one expanded row at a time, plus the ids ticked for a bulk acknowledge) and
 * the writes a row offers - Cancel, Undo, Acknowledge and Unacknowledge. Every
 * write is contribute, so a viewer reads the queue and nothing else. The
 * server's refusal is shown VERBATIM: a superseded 409 carries the reason the
 * operator needs to read.
 *
 * Nothing here acknowledges on its own: not a mount, not a poll, not a filter
 * change, not an expanded row. An acknowledgement happens only because an
 * operator clicked the one button that says so.
 */

type Props = {
  state: OperationsQueueState;
  /** The signed-in username: "Only mine" sends it as `submitted_by`. */
  me: string;
  /** Every write here is contribute; a viewer reads the queue and nothing else. */
  canContribute: boolean;
  /** The host's refetch signal after a write changed the library or the ledger. */
  onChanged?: () => void;
  onUnauthorized?: () => void;
};

/** The six statuses the server answers, in the order the ledger walks them. */
const STATUSES = ["queued", "running", "cancelling", "cancelled", "done", "failed"];

const UNDO_FAILURE = "Could not undo the operation.";
const CANCEL_FAILURE = "Could not cancel the operation.";
const ACKNOWLEDGE_FAILURE = "Could not acknowledge the operation.";
const UNACKNOWLEDGE_FAILURE = "Could not unacknowledge the operation.";
const BULK_ACKNOWLEDGE_FAILURE = "Could not acknowledge the selected operations.";

function failureDetail(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** Separates ids in the key the prune effect watches; no id can hold a NUL. */
const ID_SEPARATOR = "\u0000";

/** The ids a key names, in order; an empty key names none. */
function idList(key: string): string[] {
  return key === "" ? [] : key.split(ID_SEPARATOR);
}

export default function OperationsQueue(props: Props): React.ReactElement {
  const { state, me, canContribute, onChanged, onUnauthorized } = props;

  // Only ONE row is expanded: two narrations would read as two running
  // operations.
  const [expandedId, setExpandedId] = React.useState<string | null>(null);
  // The row whose write is in flight, so only ITS button is busy: a page-wide
  // flag would dim every row's action for a request about one of them.
  const [busyId, setBusyId] = React.useState<string | null>(null);
  // The bulk acknowledge is one write over many rows, so it has its own busy
  // flag rather than borrowing a row's id.
  const [bulkBusy, setBulkBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  // The ids the operator ticked for a bulk acknowledge. Only a row that can be
  // acknowledged now can sit here; the prune below keeps it that way.
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);

  // The rows on screen that offer Acknowledge right now. The checkbox column,
  // "Select all shown" and the bulk button all speak for exactly these, so a
  // done row or an acknowledged failure can never ride into a write.
  const acknowledgeable = state.view.filter(row => canAcknowledge(row, canContribute));
  const offeredKey = acknowledgeable.map(row => row.id).join(ID_SEPARATOR);
  const offeredIds = idList(offeredKey);
  const selectedShown = selectedIds.filter(id => offeredIds.includes(id));

  // A selection the screen can no longer offer is dropped, so an id that a
  // filter change or a refresh brought back is not resurrected into the next
  // write. Keeping the same array when nothing changed means no extra render.
  React.useEffect(() => {
    const offered = idList(offeredKey);
    setSelectedIds(current =>
      current.every(id => offered.includes(id))
        ? current
        : current.filter(id => offered.includes(id)),
    );
  }, [offeredKey]);

  function toggleSelected(id: string): void {
    setSelectedIds(current =>
      current.includes(id) ? current.filter(candidate => candidate !== id) : [...current, id],
    );
  }

  /** "Select all shown": every acknowledgeable row on screen, or clear them
   *  when they are all already ticked. */
  function toggleSelectedAll(): void {
    setSelectedIds(current => {
      const allSelected =
        offeredIds.length > 0 && offeredIds.every(id => current.includes(id));
      return allSelected ? [] : offeredIds;
    });
  }

  /** The shape every single-row write shares: one row's button goes busy, the
   *  server is asked, the ledger and the host's own data are re-read, and a
   *  refusal is shown VERBATIM. A 401 is the host's business, not a failure
   *  sentence. */
  async function runRowWrite(
    row: QueueRow,
    write: () => Promise<unknown>,
    fallback: string,
  ): Promise<void> {
    setBusyId(row.id);
    setFailure(null);
    try {
      await write();
      // The ledger changed, so the rows and the host's own data are both stale.
      await state.refresh();
      onChanged?.();
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      setFailure(failureDetail(err, fallback));
    } finally {
      setBusyId(null);
    }
  }

  function undo(row: QueueRow): Promise<void> {
    return runRowWrite(row, () => undoOperation(row.id), UNDO_FAILURE);
  }

  function cancel(row: QueueRow): Promise<void> {
    return runRowWrite(row, () => cancelOperation(row.id), CANCEL_FAILURE);
  }

  /** Says the operator has seen this failure. The row stays in the queue with
   *  its error and its steps; the refresh repaints it as acknowledged, and
   *  `onChanged` re-reads the chip so its count drops the moment this answers. */
  function acknowledge(row: QueueRow): Promise<void> {
    return runRowWrite(row, () => acknowledgeOperation(row.id), ACKNOWLEDGE_FAILURE);
  }

  /** Takes an acknowledgement back, so the failure counts again. */
  function unacknowledge(row: QueueRow): Promise<void> {
    return runRowWrite(row, () => unacknowledgeOperation(row.id), UNACKNOWLEDGE_FAILURE);
  }

  /** Acknowledges every ticked row in one write. The selection is cleared only
   *  when the server accepted the write: a refused one keeps the operator's
   *  choice so a retry is one click. */
  async function acknowledgeSelected(): Promise<void> {
    const ids = selectedShown;
    if (ids.length === 0) return;
    setBulkBusy(true);
    setFailure(null);
    try {
      await acknowledgeOperations({ ids });
      setSelectedIds([]);
      await state.refresh();
      onChanged?.();
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      setFailure(failureDetail(err, BULK_ACKNOWLEDGE_FAILURE));
    } finally {
      setBulkBusy(false);
    }
  }

  const filtered =
    state.filters.state !== "" ||
    state.filters.workflow !== "" ||
    state.filters.submitted_by !== "";

  return (
    <ReviewQueueView
      title="Operations"
      explanation="Everything the server has planned and run, newest first. Undo stays available until a later operation supersedes it."
      count={state.activeCount}
      // The tab, the h1 pill and the summary all count work in flight. An
      // unknown count omits the unit so all three places read the bare dash
      // rather than "– in flight".
      countSuffix={state.activeCount === null ? undefined : "in flight"}
      countTitle={describeQueueCount("operations", state.activeCount)}
      // A polling queue has no operator refresh to stamp.
      lastRefreshedLabel={null}
    >
      <div className="review-toolbar">
        <Select
          label="Status"
          ariaLabel="Filter by status"
          data-operations-filter-status="true"
          value={state.filters.state}
          onChange={event => state.setFilters({ state: event.target.value })}
        >
          <option value="">Any</option>
          {STATUSES.map(status => (
            <option key={status} value={status}>
              {statusLabel(status)}
            </option>
          ))}
        </Select>
        <Select
          label="Type"
          ariaLabel="Filter by type"
          data-operations-filter-workflow="true"
          value={state.filters.workflow}
          onChange={event => state.setFilters({ workflow: event.target.value })}
        >
          <option value="">Any</option>
          {OPERATION_WORKFLOWS.map(workflow => (
            <option key={workflow} value={workflow}>
              {workflowLabel(workflow)}
            </option>
          ))}
        </Select>
        {/* An auth-disabled session answers no `/me`, so it has no username to
            narrow by: the chip would name nobody. */}
        {me !== "" && (
          <Chip
            on={state.filters.submitted_by !== ""}
            data-operations-filter-mine="true"
            onClick={() =>
              state.setFilters({ submitted_by: state.filters.submitted_by !== "" ? "" : me })
            }
          >
            Only mine
          </Chip>
        )}
        <span className="review-summary num" data-operations-summary="true">
          {queueSummary(state.view, state.hasMore)}
        </span>
        {/* The bulk write, and only while there is something ticked to write:
            a viewer never sees it, and an empty selection never offers it. */}
        {canContribute && selectedShown.length > 0 && (
          <Button
            size="sm"
            loading={bulkBusy}
            data-operations-bulk-ack="true"
            onClick={() => void acknowledgeSelected()}
          >
            Acknowledge {selectedShown.length} selected
          </Button>
        )}
      </div>

      {state.loading && <p data-operations-loading="true">Loading operations...</p>}
      {/* A failure keeps the rows below and says when those rows were read
          (§6.8): Retry is the hook's own page-0 read, and the timestamp is the
          last SUCCESSFUL read, so a failed poll cannot claim the rows are
          current. `role="alert"` stays on the whole banner - the paragraph it
          replaces put the live region on a red sentence. */}
      {state.error !== null && (
        <Banner
          tone="danger"
          role="alert"
          data-operations-error="true"
          actions={
            <Button
              variant="secondary"
              loading={state.loading}
              onClick={() => void state.refresh()}
            >
              Retry
            </Button>
          }
        >
          {state.error}
          {state.lastLoadedAt !== null ? (
            <span className="text-subtle">
              {" "}The rows below are the last ones we could read, at{" "}
              {formatClock(state.lastLoadedAt)}.
            </span>
          ) : null}
        </Banner>
      )}
      {!state.loading && state.error === null && state.rows.length === 0 && (
        // Never a blank pane: an empty queue says so, and a filtered one says
        // it matched nothing rather than claiming the ledger is empty.
        <p data-operations-empty="true" className="text-sm text-muted">
          {emptyQueueLine(filtered)}
        </p>
      )}

      <OperationsTable
        rows={state.view}
        canContribute={canContribute}
        busyId={busyId}
        expandedId={expandedId}
        justDone={state.justDone}
        selectedIds={selectedShown}
        onToggle={id => setExpandedId(previous => (previous === id ? null : id))}
        onToggleSelect={toggleSelected}
        onToggleSelectAll={toggleSelectedAll}
        onAcknowledge={row => void acknowledge(row)}
        onUnacknowledge={row => void unacknowledge(row)}
        onUndo={row => void undo(row)}
        onCancel={row => void cancel(row)}
      />

      {failure !== null && (
        <p role="alert" data-operations-failure="true" className="review-detail-reason text-danger">
          {failure}
        </p>
      )}

      {state.hasMore && (
        <Button
          size="sm"
          data-operations-load-more="true"
          className="self-start"
          onClick={() => void state.loadMore()}
        >
          Load more
        </Button>
      )}
    </ReviewQueueView>
  );
}
