import React from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import Badge from "../primitives/Badge";
import Button from "../primitives/Button";
import Checkbox from "../primitives/Checkbox";
import IconButton from "../primitives/IconButton";
import { disabledWithReason } from "../primitives/disabled";
import {
  acknowledgedLine,
  canAcknowledge,
  formatTimestamp,
  progressLine,
  resultLine,
  rowAction,
  statusTone,
  stepLine,
  stepStatusLabel,
  stepTone,
  targetLabel,
  tookLine,
  type QueueRow,
  type RowAction,
} from "./operationView";

/**
 * The operations ledger as a plain semantic table, the analogue of the bundle
 * queue's list.
 *
 * `data-operations-table` names the grammar this table shares with the
 * Library's list: the header is sticky, the row's air is the density token's,
 * and `.fit`/`.num` mean what they mean everywhere else. It is deliberately NOT
 * mounted on `VirtualTable`: that shell's height cache keys one row per item, so
 * the sibling `<tr>` an expanded row appends would be unmeasured and every
 * offset below it would drift.
 *
 * The controls a row carries, and which role sees them:
 *
 * - the disclosure chevron, on every row for every role;
 * - the row's ONE action cell (Undo or Cancel), contributor only;
 * - a leading select checkbox, in its own column, and ONLY on a row that can be
 *   acknowledged (a failed row nobody has seen yet) - a viewer gets neither the
 *   column nor the control, and a row that cannot be acknowledged spends no tab
 *   stop on one;
 * - the Result cell's Acknowledge / Unacknowledge, beside the server's own
 *   sentence, contributor only, so a mis-click is reversible from the screen
 *   that showed it.
 *
 * The detail `<tr>` holds none of them, so expanding a row cannot add a tab stop
 * and the table stays reachable one row at a time.
 */

type Props = {
  rows: QueueRow[];
  canContribute: boolean;
  /** The id of the row whose action is in flight: only that button is busy. */
  busyId: string | null;
  expandedId: string | null;
  /**
   * The ids `useOperationsQueue` saw finish on the last page, mapped to when. A
   * row in here has JUST become terminal, so it wears `.row-just-done` and the
   * stylesheet fades its selection wash out once (`--mv-dur-fade`). Absent means
   * no cue, never a guess: the hook owns the diff and the expiry.
   */
  justDone?: ReadonlyMap<string, number>;
  /** The ids the operator has ticked: the bulk Acknowledge's operand. The queue
   *  owns the list and prunes it; the table only reads it, so an id here that is
   *  no longer shown or no longer acknowledgeable renders nothing. Absent reads
   *  as no selection. */
  selectedIds?: readonly string[];
  onToggle: (id: string) => void;
  /** The row's own checkbox: only an acknowledgeable row has one to tick. */
  onToggleSelect?: (id: string) => void;
  /** The header's "Select all shown": every acknowledgeable row on screen, and
   *  never a row the operator could not acknowledge. */
  onToggleSelectAll?: () => void;
  onAcknowledge?: (row: QueueRow) => void;
  onUnacknowledge?: (row: QueueRow) => void;
  onUndo: (row: QueueRow) => void;
  onCancel: (row: QueueRow) => void;
};

/** A handler a caller may leave out (a fixture rendering the table without the
 *  queue) is inert rather than a crash; the controls still show what the role
 *  allows. */
function ignoreRow(_row: QueueRow): void {}
function ignoreId(_id: string): void {}
function ignoreSelection(): void {}

/** The chevron's two faces, both hidden from assistive tech: the button's own
 *  aria-label says "Show details" / "Hide details". */
function Chevron({ open }: { open: boolean }): React.ReactElement {
  return open ? (
    <ChevronDown className="h-4 w-4" aria-hidden="true" />
  ) : (
    <ChevronRight className="h-4 w-4" aria-hidden="true" />
  );
}

/** The active row's progress track and its step narration. The track is a real
 *  progressbar; the words beside it are the same sentence its aria-label
 *  carries, so the percentage is never the only thing on screen. */
function ProgressTrack({ row }: { row: QueueRow }): React.ReactElement {
  const line = progressLine(row.operation);
  const total = row.operation.steps.length;
  const done = row.operation.steps.filter(step => step.status === "done").length;
  const pct = total === 0 ? 0 : (done / total) * 100;
  return (
    <>
      <span
        className="op-progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-label={line ?? row.statusLabel}
      >
        <span className="op-progress-fill" style={{ width: `${pct}%` }} />
      </span>
      {line !== null && <span className="text-subtle num">{line}</span>}
    </>
  );
}

/** The row's one action, or the word that takes its place. A viewer's action is
 *  no button at all, and a folded row says Superseded / Undone rather than
 *  offering a write the server would refuse. */
function RowAction({
  action,
  row,
  busyId,
  onUndo,
  onCancel,
}: {
  action: RowAction;
  row: QueueRow;
  busyId: string | null;
  onUndo: (row: QueueRow) => void;
  onCancel: (row: QueueRow) => void;
}): React.ReactElement | null {
  switch (action) {
    case "undo":
      return (
        <Button
          size="sm"
          variant="ghost"
          loading={busyId === row.id}
          data-operations-action="undo"
          onClick={() => onUndo(row)}
        >
          Undo
        </Button>
      );
    case "cancel":
      return (
        <Button
          size="sm"
          variant="ghost"
          loading={busyId === row.id}
          data-operations-action="cancel"
          onClick={() => onCancel(row)}
        >
          Cancel
        </Button>
      );
    case "superseded":
      return <span className="text-subtle">Superseded</span>;
    case "undone":
      return <span className="text-subtle">Undone</span>;
    default:
      return null;
  }
}

/** The acknowledgement door a failed row carries beside the server's sentence:
 *  Acknowledge while nobody has seen the failure, Unacknowledge once somebody
 *  has - a mis-click is reversible from the screen that showed it. A viewer is
 *  offered neither, and no other status has anything to acknowledge.
 *
 *  The `data-operations-ack`/`data-operations-unack` hooks are deliberately NOT
 *  `data-operations-action`: that attribute names the row's ONE action cell at
 *  the end of the row, and this cell comes FIRST in DOM order, so reusing it
 *  would shadow every existing `[data-operations-action]` selector. */
function AcknowledgeControl({
  row,
  canContribute,
  busyId,
  onAcknowledge,
  onUnacknowledge,
}: {
  row: QueueRow;
  canContribute: boolean;
  busyId: string | null;
  onAcknowledge: (row: QueueRow) => void;
  onUnacknowledge: (row: QueueRow) => void;
}): React.ReactElement | null {
  if (row.status !== "failed") return null;
  if (canAcknowledge(row, canContribute)) {
    return (
      <Button
        size="sm"
        variant="ghost"
        loading={busyId === row.id}
        data-operations-ack="true"
        onClick={() => onAcknowledge(row)}
      >
        Acknowledge
      </Button>
    );
  }
  if (canContribute && row.acknowledged) {
    return (
      <Button
        size="sm"
        variant="ghost"
        loading={busyId === row.id}
        data-operations-unack="true"
        onClick={() => onUnacknowledge(row)}
      >
        Unacknowledge
      </Button>
    );
  }
  return null;
}

export default function OperationsTable({
  rows,
  canContribute,
  busyId,
  expandedId,
  justDone,
  selectedIds = [],
  onToggle,
  onToggleSelect = ignoreId,
  onToggleSelectAll = ignoreSelection,
  onAcknowledge = ignoreRow,
  onUnacknowledge = ignoreRow,
  onUndo,
  onCancel,
}: Props): React.ReactElement {
  // The rows the screen may offer an Acknowledge for. The header's "Select all
  // shown" speaks for exactly these and nothing else, so a done row or an
  // acknowledged failure can never be swept into a bulk write.
  const acknowledgeableIds = rows
    .filter(row => canAcknowledge(row, canContribute))
    .map(row => row.id);
  const selectedShown = acknowledgeableIds.filter(id => selectedIds.includes(id));
  const allSelected =
    acknowledgeableIds.length > 0 && selectedShown.length === acknowledgeableIds.length;
  return (
    <table className="table" data-operations-table="true" aria-label="Operations ledger">
      <thead>
        <tr>
          {canContribute && (
            <th scope="col" className="fit" aria-label="Select">
              <Checkbox
                ariaLabel="Select all shown"
                checked={allSelected}
                indeterminate={!allSelected && selectedShown.length > 0}
                {...disabledWithReason(
                  acknowledgeableIds.length === 0
                    ? "No failure on screen can be acknowledged"
                    : null,
                )}
                onChange={() => onToggleSelectAll()}
              />
            </th>
          )}
          <th scope="col" className="fit" aria-label="Details" />
          <th scope="col" className="fit">
            Status
          </th>
          <th scope="col">Operation</th>
          <th scope="col">Target</th>
          <th scope="col" className="fit">
            By
          </th>
          <th scope="col" className="fit num">
            Started
          </th>
          <th scope="col" className="num fit">
            Took
          </th>
          <th scope="col" className="op-result">
            Result
          </th>
          <th scope="col" className="fit">
            Undo
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(row => {
          const expanded = expandedId === row.id;
          const detailId = `operations-row-${row.id}`;
          const action = rowAction(row, canContribute);
          // The Result cell's one line, hoisted: the cell's `title` carries this
          // exact string, because the column is the one place a server's numbers
          // can be wider than the viewport (an active row narrates its step
          // instead).
          const result = row.active
            ? progressLine(row.operation) ?? row.statusLabel
            : resultLine(row);
          // The server's order is the payload's, not necessarily the index
          // order the runner narrates in.
          const steps = [...row.operation.steps].sort((left, right) => left.index - right.index);
          // The acknowledgement fact, when the row carries one: a row nobody has
          // acknowledged says nothing here at all.
          const acknowledged = acknowledgedLine(row);
          return (
            <React.Fragment key={row.id}>
              <tr
                data-operations-row={row.id}
                className={justDone?.has(row.id) ? "row-just-done" : undefined}
              >
                {canContribute && (
                  <td className="fit">
                    {/* A checkbox ONLY where the row can actually be
                        acknowledged: a done row, a running row and a failure
                        somebody has already seen spend no tab stop on one. */}
                    {canAcknowledge(row, canContribute) && (
                      <Checkbox
                        ariaLabel={`Select ${row.workflowLabel}`}
                        checked={selectedIds.includes(row.id)}
                        data-operations-select="true"
                        onChange={() => onToggleSelect(row.id)}
                      />
                    )}
                  </td>
                )}
                <td className="fit">
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label={`${expanded ? "Hide" : "Show"} details for ${row.workflowLabel}`}
                    title={`${expanded ? "Hide" : "Show"} details for ${row.workflowLabel}`}
                    aria-expanded={expanded}
                    aria-controls={detailId}
                    data-operations-expand="true"
                    onClick={() => onToggle(row.id)}
                  >
                    <Chevron open={expanded} />
                  </IconButton>
                </td>
                <td className="fit">
                  <Badge tone={statusTone(row.status)} data-operations-status={row.status}>
                    {row.statusLabel}
                  </Badge>
                </td>
                {/* The shared `.namecell`/`.n` pair is what carries the row's
                    one emphasis: `.n` is styled only inside a namecell. */}
                <td title={row.workflowLabel}>
                  <div className="namecell">
                    <span className="n" data-operations-workflow={row.workflow}>
                      {row.workflowLabel}
                    </span>
                  </div>
                </td>
                <td
                  className="font-mono text-subtle"
                  data-operations-target={row.target}
                  title={targetLabel(row.target)}
                >
                  {targetLabel(row.target)}
                </td>
                <td className="fit" data-operations-submitter={row.submitter}>
                  {row.submitter}
                </td>
                <td className="fit num" data-operations-started={row.started ?? ""}>
                  {formatTimestamp(row.started)}
                </td>
                <td className="num fit" data-operations-took="true">
                  {tookLine(row.started, row.finished)}
                </td>
                <td className="op-result" data-operations-result="true" title={result}>
                  {row.active ? (
                    <ProgressTrack row={row} />
                  ) : (
                    <>
                      {/* The sentence is its own element because the cell is no
                          longer the sentence alone on a failed contributor row:
                          the acknowledgement line and its button follow it. */}
                      <span data-operations-result-sentence="true">
                        <span className={row.status === "failed" ? "text-danger" : undefined}>
                          {result}
                        </span>
                      </span>
                      {acknowledged !== "" && (
                        <>
                          {" "}
                          <span className="text-subtle" data-operations-acknowledged="true">
                            {acknowledged}
                          </span>
                        </>
                      )}
                      <AcknowledgeControl
                        row={row}
                        canContribute={canContribute}
                        busyId={busyId}
                        onAcknowledge={onAcknowledge}
                        onUnacknowledge={onUnacknowledge}
                      />
                    </>
                  )}
                </td>
                <td className="fit" data-operations-action={action ?? "none"}>
                  <RowAction
                    action={action}
                    row={row}
                    busyId={busyId}
                    onUndo={onUndo}
                    onCancel={onCancel}
                  />
                </td>
              </tr>
              {expanded && (
                <tr data-operations-detail-row={row.id}>
                  <td colSpan={canContribute ? 10 : 9} className="op-detail" id={detailId}>
                    <dl className="op-facts">
                      <div className="op-fact">
                        <dt>Submitted</dt>
                        <dd>{formatTimestamp(row.created)}</dd>
                      </div>
                      <div className="op-fact">
                        <dt>Started</dt>
                        <dd>{formatTimestamp(row.started)}</dd>
                      </div>
                      <div className="op-fact">
                        <dt>Finished</dt>
                        <dd>{formatTimestamp(row.finished)}</dd>
                      </div>
                      <div className="op-fact">
                        <dt>Operation ID</dt>
                        <dd className="font-mono" data-operations-detail-id="true">
                          {row.id}
                        </dd>
                      </div>
                    </dl>
                    <ol className="op-steps">
                      {steps.map(step => (
                        <li
                          key={step.index}
                          data-operations-step="true"
                          data-operations-step-op={step.op}
                          data-operations-step-status={step.status}
                        >
                          <Badge tone={stepTone(step.status)}>{stepStatusLabel(step.status)}</Badge>
                          <span>{stepLine(step)}</span>
                        </li>
                      ))}
                    </ol>
                  </td>
                </tr>
              )}
            </React.Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
