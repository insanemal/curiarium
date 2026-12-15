import React from "react";

// Read from the domain module, never the `../../lib/api` barrel: several suites
// replace that barrel with a fixed object, so a named import from it would come
// back `undefined` there (`useBundleDetect.ts` documents the same rule).
import { listOperations, type Operation } from "../../lib/api/operations";
import { UnauthorizedError } from "../../lib/api/http";
import { isActiveStatus, queueRows, type QueueRow } from "./operationView";

/**
 * The one shared operations queue: filters, pages and a poll that runs only
 * while something on the page is still moving.
 *
 * The discipline is `ui/review/useImportRuns`' verbatim, so the two queues
 * cannot drift:
 *
 * - Fetch-on-open. `enabled` false issues no request; enabling issues exactly
 *   one read of page 0 with the current filters. A filter change is a new page
 *   0 and REPLACES the rows; `loadMore` reads the next offset and APPENDS. The
 *   route drops its `total`, so `hasMore` is only "the last page came back
 *   full" - the one honest answer available.
 * - The newest response wins. Every read takes a sequence number and only the
 *   one still holding it may paint, so a slow first page cannot land on top of
 *   a filter change.
 * - `armed` gates the requests and is deliberately NOT cleared on disable: a
 *   poll already in flight may land after the operator leaves (ADR 0011).
 * - `pollTick` keeps the chain alive. The timer effect depends on the active
 *   flag and that counter, so a failed poll - which changes no row - re-arms
 *   instead of dying with the queue frozen mid-flight.
 * - The badge is read by `load()` itself, after the page read settled and while
 *   it is still the newest. Its own effect keyed on `rows.length` would freeze
 *   the number while work starts and finishes, because a full page of terminal
 *   rows never changes length. One unfiltered page of the whole ledger is the
 *   read; a FULL page answers `null` (the dash) because it may hold more active
 *   rows than it showed, and a failed badge read is `null` too - the page read
 *   owns the queue's error sentence and the 401, so a second report would double
 *   the same news.
 * - The just-finished cue is a DIFF of the page against the rows on screen
 *   (`justFinished`), taken before the new rows are stored and kept for 1.6s.
 *   Terminal-to-terminal reads change nothing, so a poll landing mid-fade can
 *   neither restart the animation nor extend the entry, and a Load more page
 *   appends ids that were never active on screen, so it fires for none of them.
 *
 * 401 is the host's business: it calls `onUnauthorized` and writes no error
 * sentence. Any other failure becomes `Error.message` (the API layer already
 * carries the server's own `detail`) with a fallback sentence.
 */

export type OperationsFilters = {
  /** "" means every status. Otherwise one of the server's six. */
  state: string;
  /** "" means every workflow. Otherwise one of the eleven names. */
  workflow: string;
  /** "" means everyone. A username narrows to that submitter. */
  submitted_by: string;
  /** The server's `false | true | both`. The queue reads `both` and not the
   *  server's absent default, deliberately: an acknowledged failure stays in
   *  the queue marked with when and by whom, so the history is never hidden. */
  acknowledged: string;
};

export type OperationsQueueState = {
  /** The rows, in the server's order (newest first). */
  rows: Operation[];
  /** The row view models, in the server's order. */
  view: QueueRow[];
  /** The first page of this activation is in flight. */
  loading: boolean;
  /** At least one successful read, so the badge can tell `–` from `0`. */
  loaded: boolean;
  error: string | null;
  /**
   * When the page on screen was last read, in ms epoch: set on every SUCCESSFUL
   * read (first page, Load more, poll) and never cleared by a failure. That
   * asymmetry is the point - a failed refresh keeps the last good rows, so the
   * error banner can say when those rows are from instead of implying they are
   * current. `null` until the first read lands.
   */
  lastLoadedAt: number | null;
  filters: OperationsFilters;
  setFilters: (next: Partial<OperationsFilters>) => void;
  /** Page 0 of the current filters, with its own in-flight state. */
  refresh: () => Promise<void>;
  /** The next page, appended. A no-op once the last page came back short. */
  loadMore: () => Promise<void>;
  /** The last page came back full - the route drops its `total`, so this is the
   *  only honest end-of-list signal there is. */
  hasMore: boolean;
  /** Null until an unfiltered read succeeded, and null again when one failed or
   *  its page came back FULL (there may be more active rows than it showed).
   *  Otherwise the active rows the whole ledger holds, re-read after every
   *  settled page so it follows work that starts and finishes. */
  activeCount: number | null;
  /**
   * The ids that FINISHED on the last page: an id that was an active status
   * before the read and is terminal after it, mapped to the millisecond it was
   * noticed. It is the row's one-shot cue (`.row-just-done` fades the selection
   * wash out over `--mv-dur-fade`), so an entry is kept for `JUST_DONE_MS` and
   * then dropped - long enough for the animation to finish, short enough that a
   * later poll cannot re-fire it. A read that finds the row already terminal
   * changes nothing, which is what stops a poll landing mid-fade from restarting
   * it, and a Load more page can never add an entry (its ids were not on screen
   * before, so nothing was active to have finished).
   *
   * Optional HERE, where a state object is only data a surface renders: an
   * absent map means "nothing just finished", which is exactly the right cue for
   * a fixture. `useOperationsQueue` always answers with one - that half is
   * `OperationsQueueHandle` below.
   */
  justDone?: ReadonlyMap<string, number>;
};

/** What the hook itself answers: the state contract plus the one field it never
 *  leaves out, so a caller that wants the cue cannot forget it exists. */
export type OperationsQueueHandle = OperationsQueueState & {
  justDone: ReadonlyMap<string, number>;
};

type Props = {
  /** Whether the queue is open. Never gates a poll already in flight. */
  enabled: boolean;
  onUnauthorized?: () => void;
};

/** One page's worth of rows. `PAGE_SIZE` is the server's default too. */
export const PAGE_SIZE = 50;

const POLL_MS = 1500;
const EMPTY_FILTERS: OperationsFilters = {
  state: "",
  workflow: "",
  submitted_by: "",
  acknowledged: "both",
};
const ERROR_FALLBACK = "The operations queue is unavailable right now.";
/** How long a just-finished row keeps its cue. It outlives the 1.2s fade
 *  (`--mv-dur-fade`) so the animation always completes, and it is shorter than
 *  nothing in particular - the point is that it ENDS, so the class is not still
 *  on the row when the next poll lands. */
const JUST_DONE_MS = 1600;

/** Which read this is: the page 0 of an activation or a filter change, the next
 *  appended page, or a background re-read of the window already shown. */
type LoadMode = "first" | "more" | "poll";

function filterKey(filters: OperationsFilters): string {
  return `${filters.state}\u0000${filters.workflow}\u0000${filters.submitted_by}\u0000${filters.acknowledged}`;
}

function failureDetail(err: unknown): string {
  return err instanceof Error && err.message ? err.message : ERROR_FALLBACK;
}

/**
 * The ids that moved from an ACTIVE status to a terminal one between two pages:
 * the work this read has just seen finish.
 *
 * An id qualifies only if the row it names was on the PREVIOUS page and was
 * active there, so the two cases that must not fire cannot: a terminal row that
 * was already terminal (a poll re-reading a finished window) is not active
 * before, and a row a Load more page appends was not there before at all.
 *
 * Exported because it is the whole rule, and `OperationsTable`'s cue is only
 * worth anything if this is exactly what it says.
 */
export function justFinished(
  previous: readonly Operation[],
  next: readonly Operation[],
): string[] {
  if (previous.length === 0) return [];
  const wasActive = new Set<string>();
  for (const row of previous) {
    if (isActiveStatus(row.status)) wasActive.add(row.id);
  }
  if (wasActive.size === 0) return [];
  return next
    .filter(row => wasActive.has(row.id) && !isActiveStatus(row.status))
    .map(row => row.id);
}

export function useOperationsQueue({ enabled, onUnauthorized }: Props): OperationsQueueHandle {
  const [rows, setRows] = React.useState<Operation[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [loaded, setLoaded] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // See `lastLoadedAt` on `OperationsQueueState`: success stamps it, failure
  // deliberately leaves it alone.
  const [lastLoadedAt, setLastLoadedAt] = React.useState<number | null>(null);
  const [filters, setFiltersState] = React.useState<OperationsFilters>(EMPTY_FILTERS);
  const [hasMore, setHasMore] = React.useState(false);
  // Null until an unfiltered read succeeded; see the hook's doc comment.
  const [activeCount, setActiveCount] = React.useState<number | null>(null);
  // Advanced after every settled non-auth read; see the hook's doc comment.
  const [pollTick, setPollTick] = React.useState(0);
  // The ids the last page saw finish, with the ms they finished at; see
  // `justDone` on `OperationsQueueState`.
  const [justDone, setJustDone] = React.useState<ReadonlyMap<string, number>>(() => new Map());
  // One expiry per id, so a second read cannot shorten a fade that is already
  // running and an expired id cannot come back.
  const fadeTimers = React.useRef(new Map<string, number>());
  // Newest request wins: a slow read must never paint over a newer one.
  const seq = React.useRef(0);
  // One entry read per activation. See the hook's doc comment.
  const walked = React.useRef(false);
  // Gates every request; a poll survives leaving the queue.
  const armed = React.useRef(false);
  // The filters the last read was issued for, so a filter CHANGE (and not a
  // re-render with an equal literal) is what triggers the next page 0.
  const readKey = React.useRef<string | null>(null);

  // The request reads the CURRENT filters and rows through refs, so the callbacks
  // stay stable: a new filter object must not be a new `load` identity, and a
  // Load more must page from the length that is on screen now.
  const filtersRef = React.useRef(filters);
  filtersRef.current = filters;
  const rowsRef = React.useRef<Operation[]>(rows);
  rowsRef.current = rows;
  const hasMoreRef = React.useRef(hasMore);
  hasMoreRef.current = hasMore;

  /** The badge's read: one unfiltered page of the whole ledger. A full page is
   *  the only end-of-list signal the route leaves us, so it could hold more
   *  active rows than it showed - `null` is the dash, never a plausible-looking
   *  undercount. A failure is `null` too; the page read owns both the error
   *  sentence and the 401. */
  const readActiveCount = React.useCallback(async (): Promise<number | null> => {
    try {
      const page = await listOperations({ limit: PAGE_SIZE });
      if (page.length === PAGE_SIZE) return null;
      return page.filter(row => isActiveStatus(row.status)).length;
    } catch {
      return null;
    }
  }, []);

  const load = React.useCallback(
    async (mode: LoadMode): Promise<void> => {
      // Early-returning on `!enabled` here would also kill a poll the operator
      // navigated away from mid-flight, which is accepted behaviour.
      if (!armed.current) return;
      const id = ++seq.current;
      const shown = rowsRef.current;
      const offset = mode === "more" ? shown.length : 0;
      // A poll re-reads the window already on screen: page 0 alone would drop a
      // Load more from under the operator on the next tick.
      const limit = mode === "poll" ? Math.max(PAGE_SIZE, shown.length) : PAGE_SIZE;
      if (mode === "first") setLoading(true);
      try {
        const page = await listOperations({ ...filtersRef.current, limit, offset });
        if (id !== seq.current) return;
        // Diffed BEFORE the new rows are stored, against the rows that are still
        // on screen: that is the only pair that can say which row moved.
        const finished = justFinished(shown, page);
        // Both updates are issued in the same continuation, so React 18 batches
        // them into ONE commit: a row can never paint terminal without its cue,
        // nor carry a cue before it is terminal.
        //
        // An id that is already fading is skipped rather than re-armed: a poll
        // landing mid-transition must not restart the 1.2s fade from the top, and
        // it must not push its expiry out either.
        const fresh = finished.filter(finishedId => !fadeTimers.current.has(finishedId));
        if (fresh.length > 0) {
          const finishedAt = Date.now();
          setJustDone(current => {
            const next = new Map(current);
            for (const freshId of fresh) next.set(freshId, finishedAt);
            return next;
          });
          for (const freshId of fresh) {
            const timer = window.setTimeout(() => {
              fadeTimers.current.delete(freshId);
              setJustDone(current => {
                if (!current.has(freshId)) return current;
                const next = new Map(current);
                next.delete(freshId);
                return next;
              });
            }, JUST_DONE_MS);
            fadeTimers.current.set(freshId, timer);
          }
        }
        setRows(previous => (mode === "more" ? [...previous, ...page] : page));
        setHasMore(page.length === limit);
        setLoaded(true);
        setError(null);
        setLastLoadedAt(Date.now());
        setPollTick(tick => tick + 1);
        // The badge counts the WHOLE ledger, never the filtered window on
        // screen: an operator who narrowed the queue to `done` and walked away
        // still needs the chip to say work is running. Read after the page
        // settled, and painted only while this read is still the newest, so a
        // slow badge cannot land on top of a newer page's answer.
        const count = await readActiveCount();
        if (id !== seq.current) return;
        setActiveCount(count);
      } catch (err) {
        if (id !== seq.current) return;
        if (err instanceof UnauthorizedError) {
          // A revoked session is not a queue failure: stop the chain and let the
          // shell sign the operator out.
          armed.current = false;
          onUnauthorized?.();
          return;
        }
        setError(failureDetail(err));
        // The next poll must survive a failure that changed no row.
        setPollTick(tick => tick + 1);
      } finally {
        if (id === seq.current && mode === "first") setLoading(false);
      }
    },
    [onUnauthorized, readActiveCount],
  );

  /** The operator's Refresh: page 0 of the current filters, with its loading state. */
  const refresh = React.useCallback(() => load("first"), [load]);

  /** The next appended page, and a no-op when the last page was short. */
  const loadMore = React.useCallback((): Promise<void> => {
    if (!hasMoreRef.current) return Promise.resolve();
    return load("more");
  }, [load]);

  const setFilters = React.useCallback((next: Partial<OperationsFilters>) => {
    setFiltersState(previous => ({ ...previous, ...next }));
  }, []);

  // The expiry timers outlive a row that scrolls away, so they go with the hook.
  React.useEffect(
    () => () => {
      for (const timer of fadeTimers.current.values()) window.clearTimeout(timer);
      fadeTimers.current.clear();
    },
    [],
  );

  const filtersKey = filterKey(filters);

  React.useEffect(() => {
    if (!enabled) {
      // Leaving the queue only resets the entry-read guard, so re-entry
      // refetches. `armed` deliberately stays true: the in-flight poll lands.
      walked.current = false;
      return;
    }
    // React.StrictMode invokes this effect twice for the same activation; a
    // second page 0 would be a real double request. Guarding here rather than
    // from the cleanup keeps the first read alive.
    if (walked.current && readKey.current === filtersKey) return;
    armed.current = true;
    walked.current = true;
    readKey.current = filtersKey;
    void load("first");
  }, [enabled, filtersKey, load]);

  // Some row on the page is still moving, so the page is worth re-reading. The
  // counter keeps the chain alive across a failed poll that changed no row.
  const activePresent = rows.some(row => isActiveStatus(row.status));
  React.useEffect(() => {
    if (!armed.current) return;
    if (!activePresent) return;
    const timer = window.setTimeout(() => void load("poll"), POLL_MS);
    return () => window.clearTimeout(timer);
  }, [activePresent, pollTick, load]);

  const view = React.useMemo(() => queueRows(rows), [rows]);

  return {
    rows,
    view,
    loading,
    loaded,
    error,
    lastLoadedAt,
    filters,
    setFilters,
    refresh,
    loadMore,
    hasMore,
    // `null` until the unfiltered read succeeded: the badge's `–` is not `0`.
    activeCount,
    justDone,
  };
}
