import React from "react";

// Read from the domain module, never the `../../lib/api` barrel: several suites
// replace that barrel with a fixed object, so a named import from it would come
// back `undefined` there (`useBundleDetect.ts` documents the same rule).
import { listOperations, type Operation } from "../../lib/api/operations";
import { UnauthorizedError } from "../../lib/api/http";
import { isActiveStatus } from "./operationView";

/**
 * The active-work read behind the shell's chip: which operations are still
 * moving right now, so the operator can always see that work is happening
 * without opening the queue.
 *
 * The CHAIN DISCIPLINE is `useOperationsQueue`'s verbatim, so the two polls
 * cannot drift:
 *
 * - Fetch once on mount, guarded by a ref: `React.StrictMode` invokes the
 *   effect twice for the same mount, and a second read set would be a real
 *   double request. The timeout lives in an effect whose cleanup clears it, so
 *   a second mount never leaves two polling loops behind.
 * - The newest response wins. Every read set takes a sequence number and only
 *   the one still holding it may paint, so a slow read cannot land on top of a
 *   newer one.
 * - `armed` gates every request and is cleared only by a 401: a read already in
 *   flight when the shell unmounts still lands (ADR 0011's rule for the queue).
 * - `pollTick` keeps the chain alive. A failed poll changes no row, so without
 *   the counter the timer effect would never re-arm and the chip would freeze
 *   on stale work.
 *
 * The CADENCES and the ambient triggers are this hook's own, and the queue does
 * not have them: see `ACTIVE_WORK_POLL_MS` / `ACTIVE_WORK_IDLE_POLL_MS` and the
 * focus effect below.
 *
 * 401 is the host's business: it calls `onUnauthorized` and writes no error
 * sentence. Any other failure becomes `Error.message` (the API layer already
 * carries the server's own `detail`) with a fallback sentence, and leaves the
 * rows already known untouched - a failed read is not news that the work ended.
 */

/** The active states `isActiveStatus` names, read as three separate queries. */
const ACTIVE_STATES = ["queued", "running", "cancelling"] as const;

/** FAST cadence: a known active row is re-read at the queue's own cadence, so
 *  the chip moves roughly when the row moves. */
export const ACTIVE_WORK_POLL_MS = 1500;

/** IDLE cadence: a settled ledger is still re-read, just slowly - 8x the fast
 *  interval, inside the ticket's 10-15s band. Work started from another route,
 *  another tab, a post-scan Curator pass or a nightly pass is invisible from
 *  here until someone reads again, so silence is not a cadence. */
export const ACTIVE_WORK_IDLE_POLL_MS = 12000;

/** The most failed rows the chip will count. The API caps `limit`, and the chip
 *  only needs an exact small number; above the cap the count is a floor, which
 *  is still honest for "1 failed" and for "50 failed" alike. */
export const FAILED_WORK_LIMIT = 50;

const ERROR_FALLBACK = "Active work is unavailable right now.";

export type ActiveWorkState = {
  /** Active (queued/running/cancelling) operations, newest first. */
  active: Operation[];
  /** How many failed operations the chip names; 0 when the read failed too. */
  failedCount: number;
  /** A read is in flight. */
  busy: boolean;
  /** The last read's failure sentence, or null. */
  error: string | null;
  /** Force a read now (the shell calls it after it starts a scan or a mutation). */
  refresh: () => void;
};

type Props = {
  /** The shell's sign-out: a revoked session is not an active-work failure. */
  onUnauthorized: () => void;
};

function failureDetail(err: unknown): string {
  return err instanceof Error && err.message ? err.message : ERROR_FALLBACK;
}

/** Newest first, `created_at` descending then `id` descending - the tie-break
 *  `inFlightFor` already applies, so two readers of the ledger agree on which
 *  row is "the newest". */
function newestFirst(left: Operation, right: Operation): number {
  if (left.created_at !== right.created_at) {
    return left.created_at < right.created_at ? 1 : -1;
  }
  if (left.id === right.id) return 0;
  return left.id < right.id ? 1 : -1;
}

/** The union of the three answers, as one de-duplicated newest-first list. */
function mergeActive(answers: Operation[][]): Operation[] {
  const byId = new Map<string, Operation>();
  for (const rows of answers) {
    for (const operation of rows) {
      // Defensive: never trust the server's filter to be exclusive, because an
      // exit code is not a contract and a terminal row must never wear a chip.
      if (!isActiveStatus(operation.status)) continue;
      byId.set(operation.id, operation);
    }
  }
  return [...byId.values()].sort(newestFirst);
}

export function useActiveWork({ onUnauthorized }: Props): ActiveWorkState {
  const [active, setActive] = React.useState<Operation[]>([]);
  const [failedCount, setFailedCount] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Advanced after every settled non-auth read; see the hook's doc comment.
  const [pollTick, setPollTick] = React.useState(0);
  // Newest read set wins: a slow one must never paint over a newer one.
  const seq = React.useRef(0);
  // One read set per mount. See the hook's doc comment.
  const started = React.useRef(false);
  // Gates every request; cleared only by a 401.
  const armed = React.useRef(false);
  // Whether a read set is in flight, so an ambient trigger does not stack.
  const inFlight = React.useRef(false);

  const read = React.useCallback(async (force = false): Promise<void> => {
    if (!armed.current) return;
    // An ambient trigger (a poll tick, a focus, a visibilitychange) never stacks
    // a second read set on top of one already in flight: the point of the idle
    // cadence is news, not traffic, and two triggers a millisecond apart are one
    // gesture. `force` is the exception, and it is the shell's: `refresh()` runs
    // because the shell just started work itself, so dropping it would restore
    // the exact defect this ticket fixes for up to one idle interval.
    if (inFlight.current && !force) return;
    const id = ++seq.current;
    inFlight.current = true;
    setBusy(true);
    try {
      // FOUR reads: one `state=` query per active state, not a single
      // `state=`-less read. `GET /operations` takes a single `state` token, and
      // the ledger answers newest first. A branch that has been running for a
      // while can sit outside any fixed page window of a `state=`-less read, so
      // one query per active state with `limit: 1` is the only shape that finds
      // the newest queued, the newest running and the newest cancelling row
      // without inventing a query parameter or an endpoint. The fourth read is
      // the failed count the chip names, capped at the API's own limit.
      const [answers, failed] = await Promise.all([
        Promise.all(ACTIVE_STATES.map(state => listOperations({ state, limit: 1 }))),
        listOperations({ state: "failed", limit: FAILED_WORK_LIMIT }),
      ]);
      if (id !== seq.current) return;
      setActive(mergeActive(answers));
      setFailedCount(failed.filter(operation => operation.status === "failed").length);
      setError(null);
      setPollTick(tick => tick + 1);
    } catch (err) {
      if (id !== seq.current) return;
      if (err instanceof UnauthorizedError) {
        // A revoked session is not an active-work failure: stop the chain and
        // let the shell sign the operator out.
        armed.current = false;
        onUnauthorized();
        return;
      }
      setError(failureDetail(err));
      // A failed read is not an authority on how many runs failed either.
      setFailedCount(0);
      // The next poll must survive a failure that changed no row.
      setPollTick(tick => tick + 1);
    } finally {
      // Cleared only by the read set that still holds the sequence: a forced
      // read that overtook this one owns the flag now, and it is the one that
      // clears it.
      if (id === seq.current) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  }, [onUnauthorized]);

  React.useEffect(() => {
    // React.StrictMode runs this effect twice for the same mount; a second read
    // set would be a real double request. Guarding here rather than from the
    // cleanup keeps the first read alive.
    if (started.current) return;
    started.current = true;
    armed.current = true;
    void read();
  }, [read]);

  // Whether a row is known, which is what selects the cadence below.
  const activePresent = active.length > 0;
  React.useEffect(() => {
    if (!armed.current) return;
    // Two cadences, one timer. FAST while a row is known - the operator is
    // watching something move, so the chip must move with it. SLOW once the
    // ledger is settled: silence is what the owner reported as "always says
    // there is nothing happening", because a scan started on another route, a
    // post-scan Curator pass or a nightly pass never became visible until a
    // reload. `pollTick` re-arms the timer after every settled read, including a
    // failed one that changed no row.
    const interval = activePresent ? ACTIVE_WORK_POLL_MS : ACTIVE_WORK_IDLE_POLL_MS;
    const timer = window.setTimeout(() => void read(), interval);
    return () => window.clearTimeout(timer);
  }, [activePresent, pollTick, read]);

  React.useEffect(() => {
    // The idle cadence alone is not enough, and neither trigger here is
    // redundant with it or with the other:
    //
    // - `focus` is what fires when the operator comes back to this window, which
    //   is the cheap version of "did something start while I was away", and it
    //   is how a shell that was open all along learns about work started in
    //   another application.
    // - `visibilitychange`-to-visible is what fires when a BACKGROUND TAB is
    //   revealed. A hidden tab's timers are throttled by the browser, so the
    //   idle interval can be minutes late exactly when it matters; the
    //   visibility change is the only trigger that survives that throttling. A
    //   tab switch fires both this and, in most browsers, `focus` - which is why
    //   both go through `read`'s ambient dedupe and cost one read set between
    //   them.
    function onFocus(): void {
      void read();
    }
    function onVisibilityChange(): void {
      if (document.visibilityState === "visible") void read();
    }
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [read]);

  /** The shell's nudge after it starts a scan or a mutation: it forces, because
   *  a poll that happens to be in flight is not a reason to drop the shell's own
   *  news. */
  const refresh = React.useCallback((): void => {
    void read(true);
  }, [read]);

  return { active, failedCount, busy, error, refresh };
}
