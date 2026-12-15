import React from "react";

// Read from the domain module, never the `../../lib/api` barrel: several suites
// replace that barrel with a fixed object, so a named import from it would come
// back `undefined` there (`useBundleDetect.ts` documents the same rule).
import { listOperations, type Operation } from "../../lib/api/operations";
import { ServerBusyError, UnauthorizedError } from "../../lib/api/http";
import { isActiveStatus } from "./operationView";

/**
 * The active-work read behind the shell's chip: which operations are still
 * moving right now, so the operator can always see that work is happening
 * without opening the queue.
 *
 * The clock is an INTERVAL armed by the component lifecycle alone: the cadence
 * effect creates it, the effect's cleanup clears it, and nothing inside `read`
 * can stop it - not an early return, not a pending request, not a failure. The
 * owner's defect was a self-re-arming timeout whose re-arm depended on a read
 * SETTLING, so the first tick that landed while a read was in flight froze the
 * chip for the rest of the session. The one thing that stops the clock early is
 * a 401, which is terminal by design: it clears the interval and disarms the
 * hook, and the cadence effect refuses to re-arm a disarmed one.
 *
 * Two rules survive the clock and are not about it:
 *
 * - One read set per mount, guarded by a ref: `React.StrictMode` invokes the
 *   init effect twice for the same mount, and a second read set would be a real
 *   double request.
 * - `armed` gates every request and is cleared only by a 401, so a read already
 *   in flight when the shell unmounts still lands (ADR 0011's rule for the
 *   queue).
 *
 * Overlapping reads are gated by a DEADLINE, not by a latch on settling:
 * `inFlightSince` stamps each set at issue, and an ambient trigger (a poll tick,
 * a focus, a visibilitychange) is dropped only while that set is younger than
 * one idle interval. A status read still unanswered after a whole idle interval
 * is a lost request, not an in-flight one, so the clock keeps its cadence
 * instead of stopping on a request that may never answer. `refresh()` is exempt
 * unconditionally: it runs because the shell just started work itself, so
 * dropping it would restore the frozen-chip defect for up to one interval.
 *
 * Painting is monotone. Every read set takes a sequence number and may paint
 * only if that number is newer than the newest one already painted. Two sets
 * can now be in flight at once, so a set can be superseded BEFORE it settles -
 * and a slow-but-alive answer is still the freshest truth this hook has, so it
 * paints and a retry cannot starve the chip. Failures keep the strict "is this
 * still the newest set" guard: a stale failure is news about nothing.
 *
 * The residual traffic is written down rather than hidden: in a slow regime the
 * read sets overlap by up to ~ceil(latency / interval), and against an API that
 * never answers one extra read set (4 GETs) is issued per idle interval. A
 * browser's per-origin connection pool (about six connections) holds only about
 * one and a half of those sets, so it buys roughly one deadline interval and the
 * transport bounds the rest; a chip that keeps moving is worth more than those
 * reads.
 *
 * The CADENCES and the ambient triggers are this hook's own, and the queue does
 * not have them: see `ACTIVE_WORK_POLL_MS` / `ACTIVE_WORK_IDLE_POLL_MS` and the
 * focus effect below.
 *
 * 401 is the host's business: it calls `onUnauthorized` and writes no error
 * sentence. Any other failure becomes `Error.message` (the API layer already
 * carries the server's own `detail`) with a fallback sentence, and leaves the
 * rows already known untouched - a failed read is not news that the work ended.
 *
 * A BUSY answer (503, an exhausted SQLite write lock) is not a failure. It is a
 * late answer, not a different one: the API could not read the ledger because it
 * is busy writing it, so the hook marks the state `stale` and paints nothing
 * else. The fields above stay the last-known truth, the chip carries the mark in
 * its visible text, and the clock is untouched - the fast cadence keeps running
 * straight through the busy window, because silence there is what blanks the chip
 * for up to an idle interval exactly while the API is at work. A busy answer that
 * is the FIRST answer of the mount has no last-known truth to keep, so `answered`
 * tells the chip to keep rendering nothing.
 *
 * `read`'s identity must stay stable: it is a dependency of every effect here,
 * so a caller passing an inline `onUnauthorized` re-phases the interval on every
 * render - harmless, because the clock is never disarmed, but wasted work.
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

/** How long a status read may stay unanswered before an ambient trigger stops
 *  treating it as in flight. DERIVED from the idle cadence on purpose, not a
 *  second tunable: a read still silent after a whole idle interval is a lost
 *  request, not an in-flight one, and the clock must not stop for either. */
const READ_SET_DEADLINE_MS = ACTIVE_WORK_IDLE_POLL_MS;

export type ActiveWorkState = {
  /** Active (queued/running/cancelling) operations, newest first. */
  active: Operation[];
  /** How many failed operations the chip names - the ones nobody has
   *  acknowledged yet; 0 when the read failed too. */
  failedCount: number;
  /** A read is in flight. */
  busy: boolean;
  /** The last read's failure sentence, or null. */
  error: string | null;
  /** The newest read answered "busy, ask again" rather than with the ledger, so
   *  the fields above are the last-known truth and not this instant's. Never a
   *  dependency of an effect: it changes nothing about the clock or the cadence. */
  stale: boolean;
  /** A read has painted a successful answer on this mount. A busy answer with no
   *  prior paint has no last-known truth, so it is not worth a chip. */
  answered: boolean;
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
  const [stale, setStale] = React.useState(false);
  const [answered, setAnswered] = React.useState(false);
  // Newest read set wins: a slow one must never paint over a newer one.
  const seq = React.useRef(0);
  // The newest sequence number that has already painted; a set may only paint
  // above it, so a superseded-but-alive answer still lands. See the doc comment.
  const paintedSeq = React.useRef(0);
  // One read set per mount. See the hook's doc comment.
  const started = React.useRef(false);
  // Gates every request; cleared only by a 401.
  const armed = React.useRef(false);
  // When the newest read set was issued, so an ambient trigger can tell a slow
  // request from a lost one.
  const inFlightSince = React.useRef<number | null>(null);
  // The interval's id, so a 401 can stop the clock from inside `read`.
  const timer = React.useRef<number | null>(null);

  const read = React.useCallback(async (force = false): Promise<void> => {
    if (!armed.current) return;
    // An ambient trigger (a poll tick, a focus, a visibilitychange) never stacks
    // a second read set on top of one still plausibly in flight. The bound is a
    // deadline, not a latch: past one idle interval the outstanding set is
    // presumed lost, so the tick gets its read rather than waiting forever.
    // `force` is the exception, and it is the shell's: `refresh()` runs because
    // the shell just started work itself, so dropping it would restore the exact
    // defect this ticket fixes for up to one idle interval.
    const issuedAt = Date.now();
    if (
      !force &&
      inFlightSince.current !== null &&
      issuedAt - inFlightSince.current < READ_SET_DEADLINE_MS
    ) {
      return;
    }
    const id = ++seq.current;
    inFlightSince.current = issuedAt;
    setBusy(true);
    try {
      // FOUR reads: one `state=` query per active state, not a single
      // `state=`-less read. `GET /operations` takes a single `state` token, and
      // the ledger answers newest first. A branch that has been running for a
      // while can sit outside any fixed page window of a `state=`-less read, so
      // one query per active state with `limit: 1` is the only shape that finds
      // the newest queued, the newest running and the newest cancelling row
      // without inventing a query parameter or an endpoint. The fourth read is
      // the failed count the chip names, capped at the API's own limit and
      // narrowed to `acknowledged=false`: a failure an operator has already seen
      // is not work the chip should still be reporting.
      const [answers, failed] = await Promise.all([
        Promise.all(ACTIVE_STATES.map(state => listOperations({ state, limit: 1 }))),
        listOperations({ state: "failed", acknowledged: "false", limit: FAILED_WORK_LIMIT }),
      ]);
      // A set that is superseded but alive still paints: it may be the only
      // answer the chip ever gets, and it is not older than what already
      // painted. Only an answer at or below the watermark is stale.
      if (id <= paintedSeq.current) return;
      paintedSeq.current = id;
      setActive(mergeActive(answers));
      setFailedCount(
        failed.filter(
          operation => operation.status === "failed" && (operation.acknowledged_at ?? null) === null,
        ).length,
      );
      setError(null);
      setStale(false);
      setAnswered(true);
    } catch (err) {
      if (id !== seq.current) return;
      if (err instanceof UnauthorizedError) {
        // A revoked session is not an active-work failure: disarm the hook, stop
        // the clock for good and let the shell sign the operator out. Clearing
        // the interval here (and nulling the ref so the effect's own cleanup is
        // a no-op) is what makes 401 terminal: the next render cannot re-arm a
        // zombie, whatever it does to `activePresent` or `read`.
        armed.current = false;
        if (timer.current !== null) window.clearInterval(timer.current);
        timer.current = null;
        onUnauthorized();
        return;
      }
      if (err instanceof ServerBusyError) {
        // A busy answer is late, not different: the ledger could not be read, so
        // the rows above stay the last-known truth and only the staleness mark
        // moves. It must NOT touch `active`, `failedCount`, `error`, `paintedSeq`,
        // or the clock's own refs - a 503 is not a failed read, and reporting it as
        // one is what blanks the chip while the API is at work. It sits BELOW the
        // 401 check because a revoked session outranks a busy server.
        setStale(true);
        return;
      }
      setError(failureDetail(err));
      // A failed read is not an authority on how many runs failed either.
      setFailedCount(0);
    } finally {
      // Cleared only by the read set that still holds the sequence: a forced
      // read that overtook this one owns the stamp now, and it is the one that
      // clears it.
      if (id === seq.current) {
        inFlightSince.current = null;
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
    // A disarmed hook is a signed-out session: never re-arm a zombie, no matter
    // what the render after a 401 does to `activePresent` or `read`.
    if (!armed.current) return;
    // One interval, armed by this effect and cleared by its cleanup - and never
    // re-armed from inside `read`. FAST while a row is known: the operator is
    // watching something move, so the chip must move with it. SLOW once the
    // ledger is settled: silence is what the owner reported as "always says
    // there is nothing happening", because a scan started on another route, a
    // post-scan Curator pass or a nightly pass never became visible until a
    // reload. Nothing in `read` can stop this; only the component's lifecycle,
    // a 401, or a cadence change does.
    const id = window.setInterval(
      () => void read(),
      activePresent ? ACTIVE_WORK_POLL_MS : ACTIVE_WORK_IDLE_POLL_MS,
    );
    timer.current = id;
    return () => {
      window.clearInterval(id);
      if (timer.current === id) timer.current = null;
    };
  }, [activePresent, read]);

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

  return { active, failedCount, busy, error, stale, answered, refresh };
}
