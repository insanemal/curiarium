import React from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import Badge from "../primitives/Badge";
import Button from "../primitives/Button";
import IconButton from "../primitives/IconButton";
import {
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
 * The rows hold exactly two kinds of control: the disclosure chevron and the
 * row's ONE action (Undo or Cancel). The detail `<tr>` holds none, so expanding
 * a row cannot add a tab stop and the table stays reachable one row at a time.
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
  onToggle: (id: string) => void;
  onUndo: (row: QueueRow) => void;
  onCancel: (row: QueueRow) => void;
};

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

export default function OperationsTable({
  rows,
  canContribute,
  busyId,
  expandedId,
  justDone,
  onToggle,
  onUndo,
  onCancel,
}: Props): React.ReactElement {
  return (
    <table className="table" data-operations-table="true" aria-label="Operations ledger">
      <thead>
        <tr>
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
          return (
            <React.Fragment key={row.id}>
              <tr
                data-operations-row={row.id}
                className={justDone?.has(row.id) ? "row-just-done" : undefined}
              >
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
                    <span className={row.status === "failed" ? "text-danger" : undefined}>
                      {result}
                    </span>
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
                  <td colSpan={9} className="op-detail" id={detailId}>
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
