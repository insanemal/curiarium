import React from "react";

// Imported from the domain module, not the `../../lib/api` barrel: several
// App-level suites replace that barrel with a fixed object, so a new named
// import from it would throw "No export is defined on the mock".
import { UnauthorizedError } from "../../lib/api/http";
import {
  decideVocabulary,
  fetchVocabularyProposals,
  type VocabularyDecision,
  type VocabularyProposal,
  type VocabularyProposals,
} from "../../lib/api/vocabulary";

type Props = {
  /** Whether the panel is on screen. Nothing is fetched while it is not. */
  enabled: boolean;
  onUnauthorized?: () => void;
};

export type VocabularyProposalsState = {
  /** The pairs, or null until the first read settles. */
  proposals: VocabularyProposals | null;
  /** The first read of this activation is still pending. */
  loading: boolean;
  /** A failed READ. A failed decision keeps its own channel below. */
  error: string | null;
  /** A failed DECISION, kept apart so the pairs are not blamed for it. */
  actionError: string | null;
  /** A decision is in flight; both controls are locked while it is. */
  busy: boolean;
  refresh: () => Promise<void>;
  /** Merges the pair's two rows, keeping the first spelling. */
  accept: (pair: VocabularyProposal) => Promise<boolean>;
  /** Records that the two spellings are different names, so the pair is not
   *  offered again. Resolves true on success. */
  refuse: (pair: VocabularyProposal) => Promise<boolean>;
};

const READ_FALLBACK = "Unable to load the name pairs.";
const DECISION_FALLBACK = "Failed to record that decision.";

function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

/**
 * The possible-duplicates panel's one state owner: the pair list and the two
 * answers it takes.
 *
 * Fetch-on-open, never on app load, and never polled: the pairs are a read of
 * the vocabulary plus one settings list, so `enabled` is the panel appearing on
 * the suggested tab and one read happens per appearance.
 *
 * A decision is sequential by construction here - the panel locks both buttons
 * while one is in flight - and every success re-reads the list through the same
 * newest-wins path, so a slow pre-decision read cannot paint over the answer.
 */
export function useVocabularyProposals({
  enabled,
  onUnauthorized,
}: Props): VocabularyProposalsState {
  const [proposals, setProposals] = React.useState<VocabularyProposals | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  // Newest request wins: a slow pre-decision read must not paint its stale copy
  // over the decision's refetch.
  const seq = React.useRef(0);
  // One read per appearance. StrictMode invokes the effect twice in
  // development; a second read would be a real double read.
  const opened = React.useRef(false);

  const load = React.useCallback(async (): Promise<void> => {
    if (!enabled) return;
    const id = ++seq.current;
    try {
      const answer = await fetchVocabularyProposals();
      if (id !== seq.current) return;
      setProposals(answer);
      setError(null);
    } catch (err) {
      if (id !== seq.current) return;
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      setError(errorText(err, READ_FALLBACK));
    }
  }, [enabled, onUnauthorized]);

  const refresh = React.useCallback(() => load(), [load]);

  const decide = React.useCallback(
    async (decision: VocabularyDecision): Promise<boolean> => {
      setBusy(true);
      setActionError(null);
      try {
        await decideVocabulary(decision);
        await load();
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

  const accept = React.useCallback(
    (pair: VocabularyProposal): Promise<boolean> =>
      decide({
        action: "merge",
        kind: pair.kind,
        ids: pair.ids,
        canonical_name: pair.names[0],
      }),
    [decide],
  );

  const refuse = React.useCallback(
    (pair: VocabularyProposal): Promise<boolean> =>
      decide({ action: "reject_pair", kind: pair.kind, names: pair.names }),
    [decide],
  );

  React.useEffect(() => {
    if (!enabled) {
      opened.current = false;
      return;
    }
    if (opened.current) return;
    opened.current = true;
    void load();
  }, [enabled, load]);

  return {
    proposals,
    loading: enabled && proposals === null && error === null,
    error,
    actionError,
    busy,
    refresh,
    accept,
    refuse,
  };
}
