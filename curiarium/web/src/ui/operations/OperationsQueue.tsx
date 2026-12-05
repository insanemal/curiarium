import React from "react";

// Imported from the domain module, not the `../../lib/api` barrel: several
// suites replace that barrel with a fixed object, so a named import from it
// would come back `undefined` there (`useBundleDetect.ts` documents the same
// rule).
import { cancelOperation, undoOperation } from "../../lib/api/operations";
import { UnauthorizedError } from "../../lib/api/http";
import Banner from "../primitives/Banner";
import Button from "../primitives/Button";
import Chip from "../primitives/Chip";
import Select from "../primitives/Select";
import ReviewQueueView, { formatClock } from "../review/ReviewQueueView";
import { describeQueueCount } from "../review/useReviewCounts";
import OperationsTable from "./OperationsTable";
import {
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
 * (one expanded row at a time) and the two writes a row offers - Cancel and
 * Undo. Both writes are contribute, so a viewer reads the queue and nothing
 * else. The server's refusal is shown VERBATIM: a superseded 409 carries the
 * reason the operator needs to read.
 */

type Props = {
  state: OperationsQueueState;
  /** The signed-in username: "Only mine" sends it as `submitted_by`. */
  me: string;
  /** Cancel and Undo are contribute; a viewer reads the queue and nothing else. */
  canContribute: boolean;
  /** The host's refetch signal after an undo or a cancel changed the library. */
  onChanged?: () => void;
  onUnauthorized?: () => void;
};

/** The six statuses the server answers, in the order the ledger walks them. */
const STATUSES = ["queued", "running", "cancelling", "cancelled", "done", "failed"];

const UNDO_FAILURE = "Could not undo the operation.";
const CANCEL_FAILURE = "Could not cancel the operation.";

function failureDetail(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export default function OperationsQueue(props: Props): React.ReactElement {
  const { state, me, canContribute, onChanged, onUnauthorized } = props;

  // Only ONE row is expanded: two narrations would read as two running
  // operations.
  const [expandedId, setExpandedId] = React.useState<string | null>(null);
  // The row whose write is in flight, so only ITS button is busy: a page-wide
  // flag would dim every row's action for a request about one of them.
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [failure, setFailure] = React.useState<string | null>(null);

  async function undo(row: QueueRow): Promise<void> {
    setBusyId(row.id);
    setFailure(null);
    try {
      await undoOperation(row.id);
      // The ledger changed, so the rows and the host's own data are both stale.
      await state.refresh();
      onChanged?.();
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      setFailure(failureDetail(err, UNDO_FAILURE));
    } finally {
      setBusyId(null);
    }
  }

  async function cancel(row: QueueRow): Promise<void> {
    setBusyId(row.id);
    setFailure(null);
    try {
      await cancelOperation(row.id);
      await state.refresh();
      onChanged?.();
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      setFailure(failureDetail(err, CANCEL_FAILURE));
    } finally {
      setBusyId(null);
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
        onToggle={id => setExpandedId(previous => (previous === id ? null : id))}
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
