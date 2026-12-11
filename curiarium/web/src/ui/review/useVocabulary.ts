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
  type VocabularyList,
  type VocabularyUndoResult,
} from "../../lib/api/vocabulary";

type Props = {
  /** Whether the queue is open. Nothing is fetched while it is not. */
  enabled: boolean;
  onUnauthorized?: () => void;
};

export type VocabularyState = {
  list: VocabularyList | null;
  /** The first read of this activation is still pending. */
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
  /** Posts a decision and then re-reads the queue. Resolves true on success. */
  decide: (decision: VocabularyDecision) => Promise<boolean>;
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
 * The vocabulary queue's one state owner: the listing, the two mutations and
 * their failures.
 *
 * Fetch-on-entry, never on app load, and never polled: `GET /curator/vocabulary`
 * is a whole-vocabulary read, so `enabled` is the queue opening and one read
 * happens per activation. A refresh keeps the last good list on failure, so an
 * error sentence never replaces the rows the operator was reading.
 *
 * Decisions are sequential by construction here: the view locks its controls
 * while one is in flight, and every success re-reads the list through the same
 * newest-wins read path, so a slow pre-decision read cannot paint over the
 * answer.
 */
export function useVocabulary({ enabled, onUnauthorized }: Props): VocabularyState {
  const [list, setList] = React.useState<VocabularyList | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [lastBatch, setLastBatch] = React.useState<string | null>(null);
  const [undoResult, setUndoResult] = React.useState<VocabularyUndoResult | null>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = React.useState<number | null>(null);
  const [busy, setBusy] = React.useState(false);
  // Newest request wins: a slow pre-decision read must not paint its stale copy
  // over the decision's refetch.
  const seq = React.useRef(0);
  // One entry read per activation. StrictMode invokes the effect twice in
  // development; a second read would be a real double walk.
  const walked = React.useRef(false);

  const load = React.useCallback(
    async (background: boolean) => {
      if (!enabled) return;
      const id = ++seq.current;
      if (!background) setRefreshing(true);
      try {
        const answer = await fetchVocabulary();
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
    [enabled, onUnauthorized],
  );

  const refresh = React.useCallback(() => load(false), [load]);

  const decide = React.useCallback(
    async (decision: VocabularyDecision): Promise<boolean> => {
      setBusy(true);
      setActionError(null);
      setUndoResult(null);
      try {
        const result = await decideVocabulary(decision);
        setLastBatch(result.batch);
        await load(true);
        return true;
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          onUnauthorized?.();
          return false;
        }
        setActionError(errorText(err, DECISION_FALLBACK));
        return false;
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

  React.useEffect(() => {
    if (!enabled) {
      walked.current = false;
      return;
    }
    if (walked.current) return;
    walked.current = true;
    void load(true);
  }, [enabled, load]);

  return {
    list,
    loading: enabled && list === null && error === null,
    refreshing,
    error,
    actionError,
    busy,
    lastBatch,
    undoResult,
    lastRefreshedAt,
    refresh,
    decide,
    undo,
  };
}
