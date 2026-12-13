import React from "react";

// Imported from the domain modules, not the `../../lib/api` barrel: several
// suites replace that barrel with a fixed object, so a named import from it
// would come back `undefined` there (`useMountImport.ts` documents the rule).
import { UnauthorizedError } from "../../lib/api/http";
import { listOperations, type Operation } from "../../lib/api/operations";
import { inFlightFor } from "../operations/operationView";
import type { LibraryScanState } from "./useLibraryScan";

/**
 * The whole-root scan window, mirroring
 * `curiarium/api/operations_service.py::LIBRARY_SCAN_COOLDOWN_SECONDS`.
 *
 * The server has always refused a second whole-root scan inside ten minutes with
 * a 429; the client used to let the operator find that out by pressing. The door
 * reads the same ledger rows the server walks and STATES the window up front, so
 * the control that cannot act is greyed out with the time it frees, and no press
 * spends a round trip to be told no.
 */
export const SCAN_COOLDOWN_SECONDS = 600;

/** How many rows the door reads: one small read covers this scope's active row
 *  and the newest whole-root rows, and the limit keeps a busy ledger to a single
 *  request. This is a BOUND, not a proof: twenty newer NON-CHARGING rows can hide
 *  a charging row that the server's unbounded walk still finds, so the walk below
 *  is a bounded, fail-open ESTIMATE for one small read - and the server's 429,
 *  rendered inside the dialog, stays authoritative when the estimate is wrong. */
const DOOR_LIMIT = 20;

/**
 * The statuses that SPEND part of the whole-root allowance. The server's own
 * `CHARGING_SCAN_STATUSES`, copied rather than guessed: a `cancelled` run charges
 * only when it started (`started_at`), because one cancelled before it ran walked
 * nothing and costs nothing.
 */
const CHARGING_STATUSES: ReadonlySet<string> = new Set([
  "queued",
  "running",
  "cancelling",
  "done",
  "failed",
]);

export type ScanDoorPhase = "idle" | "running" | "cooldown";

export type ScanDoor = {
  phase: ScanDoorPhase;
  /** Epoch SECONDS at which the whole-library window frees, or null when no
   *  window has been spent. The `cooldown` phase is where the row STATES it; a
   *  walk that is the newest whole-root row has already started the ten minutes
   *  it will free at, so this is reported then too. */
  freesAt: number | null;
  /** Call from the dialog's `onSubmitted`: the row must not flash idle while the
   *  ledger catches up with the confirm. */
  markSubmitted: () => void;
  refresh: () => void;
};

type Props = {
  /** The shell's single read-only scan state, or `null` before it exists. */
  state: LibraryScanState | null;
  /** `library-scan` is CONTRIBUTE, so a viewer reads nothing and sees no door. */
  canContribute: boolean;
  /** What the door would scan: `""` is the whole library, anything else is a
   *  library-relative folder. */
  scope: string;
  /** False on a host with no scan surface in this state (a bundle row that is
   *  not `not-scanned`), so the hook still runs but reads nothing. */
  enabled?: boolean;
  onUnauthorized?: () => void;
};

/** The ledger's own newest-first order: `created_at desc, id desc`. */
function newestFirst(left: Operation, right: Operation): number {
  if (left.created_at !== right.created_at) return left.created_at < right.created_at ? 1 : -1;
  if (left.id === right.id) return 0;
  return left.id < right.id ? 1 : -1;
}

/** Whether one row spent part of the whole-root allowance. */
function chargesBudget(operation: Operation): boolean {
  if (operation.status === "cancelled") return operation.started_at !== null;
  return CHARGING_STATUSES.has(operation.status);
}

/**
 * The epoch second the whole-root window frees, or null when a whole-root scan
 * may be planned now.
 *
 * The walk reads rows newest-first and STOPS at the first row outside the window
 * (everything older is outside it too), which is why a newer row that spent
 * nothing is skipped rather than ending the walk. It is the server's walk in
 * shape but not in reach: it sees at most `DOOR_LIMIT` rows, so this is a BOUNDED,
 * FAIL-OPEN ESTIMATE for one small read - the 429 the server can still answer,
 * rendered inside the dialog, is what is authoritative when it is wrong.
 *
 * The arithmetic is in MILLISECONDS, because the server compares the exact age
 * (`operations_service.py::whole_root_scan_blocker`: `age >= 600`) against a
 * microsecond timestamp: flooring `created_at` would open the door up to a second
 * early. The charging row's deadline is then rounded UP to epoch seconds, so the
 * client may be a second late and never early - the safe direction.
 */
function cooldownFreesAt(rows: Operation[], nowMs: number): number | null {
  const windowMs = SCAN_COOLDOWN_SECONDS * 1000;
  const scoped = rows
    .filter(operation => operation.workflow === "library-scan" && operation.target === "")
    .sort(newestFirst);

  for (const operation of scoped) {
    const createdMs = Date.parse(operation.created_at);
    // An unreadable timestamp is no evidence either way: skipping it is the only
    // answer that neither invents a window nor hides one behind a NaN compare.
    if (!Number.isFinite(createdMs)) continue;
    // A future `created_at` gives a negative age, which charges - exactly what the
    // server does with it.
    const ageMs = nowMs - createdMs;
    if (ageMs >= windowMs) return null;
    if (chargesBudget(operation)) return Math.ceil((createdMs + windowMs) / 1000);
  }
  return null;
}

/**
 * Whether the scan door is open, already walking, or shut by the whole-root
 * window - answered from the operation ledger, because the scan STATUS carries
 * neither a `created_at` nor a `status` and so cannot know when the window ends.
 *
 * One read, once on mount and again whenever the shell's own scan read changes
 * (`running`, `finished_at`): nothing here polls. A read failure fails OPEN,
 * since refusing a scan the server would accept is worse than discovering a 429
 * once. A viewer issues no request at all.
 *
 * The run is scope-aware in both directions: a folder run must not make the
 * whole-library control read `Scanning`, and a whole-library run must not make a
 * folder row read it. A folder scope performs no cooldown walk at all - the
 * server bounds the whole root only - but still detects its own in-flight row.
 */
export function useScanDoor({
  state,
  canContribute,
  scope,
  enabled = true,
  onUnauthorized,
}: Props): ScanDoor {
  // No shell read, no door: the host does not even mount this row without one
  // (`LibraryPageHead`'s own gate), and reading the ledger for a surface that
  // cannot be drawn would be a request per Library mount for nothing.
  const active = canContribute && enabled && state !== null;
  const [rows, setRows] = React.useState<Operation[]>([]);
  // The optimistic bit, SCOPED: set the instant the operator confirms, cleared
  // only by the read it triggered settling for that same scope. A host may reuse
  // one instance across rows (a detail rail moving from folder A to folder B), and
  // an unscoped flag would make B read `Scanning` while A's read is pending.
  const [submittedScope, setSubmittedScope] = React.useState<string | null>(null);
  // Newest read wins: a slow answer must never paint over a newer one.
  const seq = React.useRef(0);
  // A host may hand this hook a fresh callback identity every render, and a READ
  // must not re-run because a parent re-rendered.
  const unauthorizedRef = React.useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;

  const read = React.useCallback(() => {
    if (!active) return;
    const id = ++seq.current;
    // The scope this read answers for. A later scope's read must not clear a bit
    // another scope set, so the clear is conditional on it.
    const readScope = scope;
    void listOperations({ workflow: "library-scan", target: readScope, limit: DOOR_LIMIT })
      .then(next => {
        if (id !== seq.current) return;
        setRows(next);
        setSubmittedScope(current => (current === readScope ? null : current));
      })
      .catch((err: unknown) => {
        if (id !== seq.current) return;
        if (err instanceof UnauthorizedError) {
          // A revoked session is the host's news; this door speaks no sentence.
          unauthorizedRef.current?.();
          return;
        }
        // Fail OPEN. See the doc comment.
        setRows([]);
        setSubmittedScope(current => (current === readScope ? null : current));
      });
  }, [active, scope]);

  const running = state?.running === true;
  const finishedAt = state?.scan?.finished_at ?? null;

  // One read on mount and one whenever the shell's scan read changes: the ledger
  // holds the row, so neither a poll nor a second status read is armed here.
  React.useEffect(() => {
    read();
  }, [read, running, finishedAt]);

  const inFlight = React.useMemo(() => inFlightFor(rows, "library-scan", scope), [rows, scope]);
  // The shell's own read, scope-aware: `state.running` alone says a walk holds
  // the slot, not WHICH scope it walks.
  const scanning = running && state?.scan?.scope === scope;
  // The bit counts only for the scope that set it.
  const submitted = submittedScope === scope;
  const busy = submitted || inFlight !== null || scanning;
  // The whole root only. A folder scan has no cooldown, so a folder door walks
  // no rows at all and can never invent one.
  const cooldown = scope === "" ? cooldownFreesAt(rows, Date.now()) : null;

  // ONE self-cancelling timer at the moment the window frees: the door re-reads
  // then, so a spent window re-opens itself without the operator reloading.
  React.useEffect(() => {
    if (cooldown === null) return;
    const delay = Math.max(0, cooldown * 1000 - Date.now());
    const timer = window.setTimeout(read, delay);
    return () => window.clearTimeout(timer);
  }, [cooldown, read]);

  const markSubmitted = React.useCallback(() => {
    setSubmittedScope(scope);
    read();
  }, [read, scope]);

  // A walk outranks the window: `Scanning` is the stronger, truer statement about
  // a row that is still walking, and the window it spends is what `freesAt`
  // already carries.
  let phase: ScanDoorPhase = "idle";
  if (busy) phase = "running";
  else if (cooldown !== null) phase = "cooldown";

  return { phase, freesAt: cooldown, markSubmitted, refresh: read };
}
