import React from "react";

// Imported from the domain modules, not the `../../lib/api` barrel: several
// App-level suites replace that barrel with a fixed object, so a new named
// import from it would throw "No export is defined on the mock".
import { UnauthorizedError } from "../../lib/api/http";
import {
  decideVocabulary,
  fetchVocabulary,
  undoVocabulary,
  type VocabularyDecision,
  type VocabularyDecisionResult,
  type VocabularyKind,
  type VocabularyList,
  type VocabularyOrder,
  type VocabularyStatus,
  type VocabularyUndoResult,
} from "../../lib/api/vocabulary";
import { lastBatchAfter } from "./vocabularyRows";

type Props = {
  /** Whether the queue is open. Nothing is fetched while it is not. */
  enabled: boolean;
  onUnauthorized?: () => void;
};

/**
 * The one page the queue is looking at, fully answered - no `undefined` to inherit
 * a default from.
 *
 * It mirrors the route's own defaults (`maker`, `suggested`, `rank`, first page,
 * 100 rows), so the first read of a fresh queue is the route's default answer
 * rather than an unfiltered whole-library list.
 */
export type VocabularyQueryState = {
  kind: VocabularyKind;
  status: VocabularyStatus;
  order: VocabularyOrder;
  offset: number;
  limit: number;
};

/** One page's worth. The route caps `limit` at 500 and defaults it to 100; the
 *  queue reads the default, so a page is one screenful of SQL either way. */
export const VOCABULARY_PAGE_SIZE = 100;

/** The route's defaults, named once so the hook's first read and the API's own
 *  defaults cannot drift apart. */
export const DEFAULT_VOCABULARY_QUERY: VocabularyQueryState = {
  kind: "maker",
  status: "suggested",
  order: "rank",
  offset: 0,
  limit: VOCABULARY_PAGE_SIZE,
};

export type VocabularyState = {
  list: VocabularyList | null;
  /** The page being displayed, and the filters that produced it. */
  query: VocabularyQueryState;
  /** The first read of this activation (or of this page) is still pending. */
  loading: boolean;
  /** An operator-requested refresh is in flight. */
  refreshing: boolean;
  /** A failed READ. A failed decision keeps its own channel below. */
  error: string | null;
  /** A failed DECISION or UNDO, kept apart so the rows are not blamed for it. */
  actionError: string | null;
  /** A decision or undo is in flight; every mutating control is locked. */
  busy: boolean;
  /** The batch the last successful decision produced, for Undo. */
  lastBatch: string | null;
  /** The last undo's answer, so its skips can be named. */
  undoResult: VocabularyUndoResult | null;
  lastRefreshedAt: number | null;
  refresh: () => Promise<void>;
  /**
   * Change the page or a filter. A filter change (`kind`, `status`, `order`)
   * resets the page in the SAME state update, so the queue never asks for page
   * five of a filter that holds three pages.
   */
  setQuery: (patch: Partial<VocabularyQueryState>) => void;
  /**
   * Posts a decision and then re-reads the queue. Resolves the server's answer
   * on success and null on failure, so a caller that has something to show once
   * a decision lands (the paste's own report) does not have to read it back out
   * of state; a caller that only cares whether it worked tests truthiness.
   */
  decide: (decision: VocabularyDecision) => Promise<VocabularyDecisionResult | null>;
  /** Undoes the last decision batch, if there is one. */
  undo: () => Promise<boolean>;
};

const READ_FALLBACK = "Unable to load the vocabulary queue.";
const DECISION_FALLBACK = "Failed to record the decision.";
const UNDO_FALLBACK = "Failed to undo that decision.";

function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

/**
 * The key a read is remembered by: every field of the query, in one string.
 *
 * It is what makes "one read per page" and "a filter change really refetches" the
 * same rule instead of two. Comparing the OBJECT would re-read on every render
 * that rebuilt it; comparing a field at a time is how a `kind` change slips in
 * without its `offset` reset.
 */
function queryKey(query: VocabularyQueryState): string {
  return `${query.kind}|${query.status}|${query.order}|${query.offset}|${query.limit}`;
}

/**
 * The vocabulary queue's one state owner: the page, the filters that chose it,
 * the two mutations and their failures.
 *
 * Fetch-on-entry, never on app load, and never polled: `GET /curator/vocabulary`
 * answers ONE PAGE of SQL, and `enabled` is the queue opening. A refresh keeps the
 * last good page on failure, so an error sentence never replaces the rows the
 * operator was reading.
 *
 * There is exactly ONE effect, keyed on the serialised query. That single key is
 * what makes the two rules that used to fight each other both hold: StrictMode
 * invokes the effect twice in development and the second run finds the key
 * already walked, so a double mount still reads once; and a query change IS a new
 * key, so it genuinely refetches rather than being smothered by an "already
 * walked" flag that only ever meant "once per activation".
 *
 * Decisions are sequential by construction here: the view locks its controls
 * while one is in flight, and every success re-reads the list through the same
 * newest-wins read path, so a slow pre-decision read cannot paint over the
 * answer.
 */
export function useVocabulary({ enabled, onUnauthorized }: Props): VocabularyState {
  const [list, setList] = React.useState<VocabularyList | null>(null);
  const [query, setQueryState] = React.useState<VocabularyQueryState>(DEFAULT_VOCABULARY_QUERY);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [lastBatch, setLastBatch] = React.useState<string | null>(null);
  const [undoResult, setUndoResult] = React.useState<VocabularyUndoResult | null>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = React.useState<number | null>(null);
  const [busy, setBusy] = React.useState(false);
  // Newest request wins: a slow pre-decision read must not paint its stale copy
  // over the decision's refetch, and a slow page two must not paint over page
  // three.
  const seq = React.useRef(0);
  // The query key already read for this activation. StrictMode invokes the effect
  // twice in development; a second read of the same page would be a real double
  // walk, while a DIFFERENT key is a read the operator asked for.
  const walked = React.useRef<string | null>(null);

  const load = React.useCallback(
    async (background: boolean) => {
      if (!enabled) return;
      const id = ++seq.current;
      if (!background) setRefreshing(true);
      try {
        // Every field is sent, so the answer's `offset`/`limit` echo is the page
        // this hook asked for and the pager can trust it verbatim.
        const answer = await fetchVocabulary({ ...query });
        if (id !== seq.current) return;
        setList(answer);
        setError(null);
        setLastRefreshedAt(Date.now());
      } catch (err) {
        if (id !== seq.current) return;
        if (err instanceof UnauthorizedError) {
          onUnauthorized?.();
          return;
        }
        setError(errorText(err, READ_FALLBACK));
      } finally {
        if (id === seq.current && !background) setRefreshing(false);
      }
    },
    [enabled, onUnauthorized, query],
  );

  const refresh = React.useCallback(() => load(false), [load]);

  /**
   * Change what the queue is looking at.
   *
   * The offset belongs to the FILTER, not to the operator: a filter change goes
   * back to the first page in the same state update, so there is never a render
   * that fetches the old page number under the new filter (an empty table the
   * operator reads as "nothing here").
   */
  const setQuery = React.useCallback((patch: Partial<VocabularyQueryState>) => {
    setQueryState(current => {
      const next = { ...current, ...patch };
      const filterChanged =
        (patch.kind !== undefined && patch.kind !== current.kind) ||
        (patch.status !== undefined && patch.status !== current.status) ||
        (patch.order !== undefined && patch.order !== current.order);
      return filterChanged ? { ...next, offset: 0 } : next;
    });
  }, []);

  const decide = React.useCallback(
    async (decision: VocabularyDecision): Promise<VocabularyDecisionResult | null> => {
      setBusy(true);
      setActionError(null);
      setUndoResult(null);
      try {
        const result = await decideVocabulary(decision);
        // An `add_list` whose every line was already known, blank or refused
        // changed no row, so its batch is NO Undo target: the door stays shut
        // rather than offering to restore rows the server never wrote.
        setLastBatch(lastBatchAfter(result));
        await load(true);
        return result;
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          onUnauthorized?.();
          return null;
        }
        setActionError(errorText(err, DECISION_FALLBACK));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [load, onUnauthorized],
  );

  const undo = React.useCallback(async (): Promise<boolean> => {
    if (lastBatch === null) return false;
    setBusy(true);
    setActionError(null);
    try {
      const result = await undoVocabulary(lastBatch);
      setUndoResult(result);
      setLastBatch(null);
      await load(true);
      return true;
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return false;
      }
      setActionError(errorText(err, UNDO_FALLBACK));
      return false;
    } finally {
      setBusy(false);
    }
  }, [lastBatch, load, onUnauthorized]);

  const key = queryKey(query);

  React.useEffect(() => {
    if (!enabled) {
      // Leaving the queue forgets what was read, so re-entering it reads once
      // again - the same "one read per activation" the flag always meant. A
      // query change does NOT come through here: that is a new key, below.
      walked.current = null;
      return;
    }
    if (walked.current === key) return;
    walked.current = key;
    void load(true);
  }, [enabled, key, load]);

  return {
    list,
    query,
    loading: enabled && list === null && error === null,
    refreshing,
    error,
    actionError,
    busy,
    lastBatch,
    undoResult,
    lastRefreshedAt,
    refresh,
    setQuery,
    decide,
    undo,
  };
}
