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
 * The polling discipline is `useOperationsQueue`'s verbatim, so the two polls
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
 * 401 is the host's business: it calls `onUnauthorized` and writes no error
 * sentence. Any other failure becomes `Error.message` (the API layer already
 * carries the server's own `detail`) with a fallback sentence, and leaves the
 * rows already known untouched - a failed read is not news that the work ended.
 */

/** The active states `isActiveStatus` names, read as three separate queries. */
const ACTIVE_STATES = ["queued", "running", "cancelling"] as const;

/** How often a known active row is re-read. Same interval the queue polls at. */
export const ACTIVE_WORK_POLL_MS = 1500;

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
  /** The newest finished operation, or null: narration for the chip's
   *  disclosure, not a count of finished work and not a control surface. It is
   *  optional so a state built by hand before this read existed (a host's own
   *  fixture) still types; the hook always answers it. */
  lastDone?: Operation | null;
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
  const [lastDone, setLastDone] = React.useState<Operation | null>(null);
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

  const read = React.useCallback(async (): Promise<void> => {
    if (!armed.current) return;
    const id = ++seq.current;
    setBusy(true);
    try {
      // THREE reads for the active states, not one: `GET /operations` takes a
      // single `state` token, and the ledger answers newest first. A branch that
      // has been running for a while can sit outside any fixed page window of a
      // `state=`-less read, so one query per active state with `limit: 1` is the
      // only shape that finds the newest queued, the newest running and the
      // newest cancelling row without inventing a query parameter or an endpoint.
      // The fourth read is the failed count the chip names, capped at the API's
      // own limit. The fifth read is the newest finish, so the chip can narrate
      // it without reading the ledger.
      const [answers, failed, done] = await Promise.all([
        Promise.all(ACTIVE_STATES.map(state => listOperations({ state, limit: 1 }))),
        listOperations({ state: "failed", limit: FAILED_WORK_LIMIT }),
        listOperations({ state: "done", limit: 1 }),
      ]);
      if (id !== seq.current) return;
      setActive(mergeActive(answers));
      setFailedCount(failed.filter(operation => operation.status === "failed").length);
      // Never trust the server's filter: only a row it calls `done` may be
      // narrated as the newest finish.
      setLastDone(done.find(operation => operation.status === "done") ?? null);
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
      // `lastDone` is deliberately left untouched: a failed read is not news
      // that the finish did not happen, the same rule the active rows follow.
      // The next poll must survive a failure that changed no row.
      setPollTick(tick => tick + 1);
    } finally {
      if (id === seq.current) setBusy(false);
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

  // Poll ONLY while an active row is known: once every row the server answered
  // is terminal there is nothing left to narrate, and a settled ledger must not
  // be hammered from every route in the app. The counter re-arms the timer
  // after a failed poll that changed no row.
  const activePresent = active.length > 0;
  React.useEffect(() => {
    if (!armed.current) return;
    if (!activePresent) return;
    const timer = window.setTimeout(() => void read(), ACTIVE_WORK_POLL_MS);
    return () => window.clearTimeout(timer);
  }, [activePresent, pollTick, read]);

  /** The shell's nudge after it starts a scan or a mutation. */
  const refresh = React.useCallback((): void => {
    void read();
  }, [read]);

  return { active, failedCount, lastDone, busy, error, refresh };
}
