import type { ReactElement } from "react";

import type { MountImportStatus } from "../../lib/api/settings";
import {
  countsLine,
  formatDuration,
  formatTime,
  isFailure,
  modeLabel,
  neverRan,
  reason,
  rejectedNote,
  statusLabel,
} from "../../lib/mountImport";
import type { MountImportState } from "./useMountImport";
import Badge, { type BadgeTone } from "../primitives/Badge";

const MAX_VISIBLE_ERRORS = 5;

/** The one sentence the running state owes the operator: the ledger writes a
 *  walk's counters with its result, so there is genuinely nothing to count yet
 *  and a line of zeros would be a claim the server has not made. */
const COUNTERS_LATER =
  "The walk's counters are reported when it finishes: the operations ledger records a run's totals with its result, not while it runs.";

/** The one sentence the panel owes before any walk has run, shared by the two
 *  shapes of that state: no row read yet (`status === null`) and the empty row
 *  the API answers in its place (`status.status === null`). */
const NEVER_RAN =
  "No mounted import has run. Imports from mounted folders appear here while they walk.";

function timingLine(status: MountImportStatus): string {
  const started = formatTime(status.started_at);
  const finished = formatTime(status.finished_at);
  const duration = formatDuration(status.started_at, status.finished_at);
  const parts: string[] = [];
  if (started) parts.push(`Started ${started}`);
  if (finished) parts.push(`finished ${finished}`);
  if (duration) parts.push(duration);
  return parts.join(" · ");
}

function statusTone(status: MountImportStatus): BadgeTone {
  return isFailure(status) ? "danger" : "neutral";
}

function reasonToneClass(status: MountImportStatus): string {
  if (isFailure(status)) return "text-danger";
  return "text-muted";
}

function ErrorList({ errors }: { errors: string[] }) {
  const visible = errors.slice(0, MAX_VISIBLE_ERRORS);
  const hidden = errors.length - visible.length;
  if (!visible.length) return null;

  return (
    <div className="rounded-md border border-dashed border-panel-strong p-3 font-mono text-[11px] break-all">
      {visible.map((message, index) => (
        <div key={index}>{message}</div>
      ))}
      {hidden > 0 && <div className="opacity-70">+{hidden} more</div>}
    </div>
  );
}

/** A walk in flight: its mode and its clock, and the words that say why there is
 *  no counters line yet. Deliberately no number is printed here. */
function RunningWalk({ status }: { status: MountImportStatus }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm font-medium">Import in progress</p>
      <p className="text-xs opacity-80">{modeLabel(status)}</p>
      <p className="text-xs opacity-80">{timingLine(status)}</p>
      <p className="text-xs opacity-80">{COUNTERS_LATER}</p>
    </div>
  );
}

/** A walk that ended, whatever the ending was. The counters, the oversize note,
 *  the failure sentence and the reason all come off the one ledger row. */
function FinishedWalk({ status }: { status: MountImportStatus }) {
  const rejected = rejectedNote(status);
  const why = reason(status);

  return (
    <div className="flex flex-col gap-1">
      <Badge tone={statusTone(status)}>{statusLabel(status)}</Badge>
      <p className="text-xs opacity-80">{modeLabel(status)}</p>
      <p className="text-xs opacity-80">{timingLine(status)}</p>
      <p className="text-xs opacity-80">{countsLine(status)}</p>
      {rejected && <p className="text-xs opacity-80">{rejected}</p>}
      {status.error && <p className="text-xs text-danger">{status.error}</p>}
      {why && <p className={`text-xs ${reasonToneClass(status)}`}>{why}</p>}
      <ErrorList errors={status.errors} />
    </div>
  );
}

/**
 * The newest mounted import inside the Imports running queue. The queue's header
 * already carries the title, count and Refresh, so this panel only states the
 * walk itself. It has five states:
 *
 * - never ran (no row read yet): one line of text, no panel around it;
 * - never ran as the API's empty ledger row: the same one line;
 * - loading the first read: a line inside the panel;
 * - the first read failed: the error and its `Try again`, inside the panel;
 * - the walk itself: in flight, or finished with the facts off its ledger row.
 *
 * "Never run" is the empty ledger row too: with no `mount-import` operation the
 * API answers a status whose own `status` is null, and its zeroed counters are
 * not a walk that found nothing, so that row says the same single sentence.
 *
 * The walk is an operation in the shared ledger now, so the copy says so: there
 * is no run history to page and no live overlay to fill in, only one row whose
 * step reports its totals when it finishes.
 */
export default function MountImportPanel({
  state,
}: {
  state: MountImportState;
}): ReactElement {
  const { status, loading, error } = state;
  const walking = status !== null && status.running;
  const emptyLedger = status !== null && neverRan(status);

  // Never ran, in either shape, is a state with no data: one line of text and
  // no card. A bordered panel of prose for a state that owes no facts is the
  // box the design forbids (F12) - the container belongs to a walk that ran.
  const idle = emptyLedger || (status === null && !loading && !error);
  if (idle) {
    return <p className="text-sm opacity-80">{NEVER_RAN}</p>;
  }

  return (
    <div className="review-panel">
      {walking && <RunningWalk status={status} />}
      {status && !walking && (
        <div className="flex flex-col gap-1">
          <p className="text-sm font-medium">No walk currently running</p>
          <FinishedWalk status={status} />
        </div>
      )}
      {status === null && loading && <p className="text-sm">Loading the mount import...</p>}
      {status === null && !loading && error && (
        <div className="flex flex-col gap-1">
          <p className="text-sm text-danger">{error}</p>
          <div>
            <button
              type="button"
              className="review-refresh"
              disabled={state.refreshing}
              onClick={() => void state.refresh()}
            >
              {state.refreshing ? "Trying…" : "Try again"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
