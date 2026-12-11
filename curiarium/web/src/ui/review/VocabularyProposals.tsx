import React from "react";

import Panel from "../primitives/Panel";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import { useVocabularyProposals } from "./useVocabularyProposals";

type Props = {
  /** Whether the panel is on screen. Nothing is fetched while it is not. */
  enabled: boolean;
  /** Accepting or refusing is CONTRIBUTE; a viewer still reads the questions. */
  canContribute: boolean;
  onUnauthorized?: () => void;
  /** Called after a decision lands, so the queue beneath can re-read its rows:
   *  an Accept merges two of them and the table would otherwise show both. */
  onDecided?: () => void;
};

const BUSY_REASON = "Another decision is in progress";

/** How many rows carry one spelling, in the queue's own words. */
function carriedLine(count: number): string {
  return count === 1 ? "1 row carries this name" : `${count} rows carry this name`;
}

/** What deciding this pair would change, as the server measured it.
 *
 * Two numbers, never one: `rows` is how many catalogue rows a confirm would
 * propose a place for and `moves` is how many files would actually move. They
 * are not the same fact, and calling the file count a row count would overstate
 * what a merge does - a merge moves nothing at all, which is why the sentence
 * names the confirm it stands in for. */
function wouldMoveLine(rows: number, moves: number): string {
  if (rows === 0 && moves === 0) return "Confirming both would change nothing.";
  const rowWord = rows === 1 ? "row" : "rows";
  const fileWord = moves === 1 ? "file" : "files";
  return `Confirming both would propose ${rows} ${rowWord} and move ${moves} ${fileWord}.`;
}

/**
 * The possible-duplicates panel: one row per pair of suggested names that look
 * like the same name.
 *
 * It asks a QUESTION. `Accept` merges the pair's two rows and keeps the first
 * spelling; `Never` records that the two spellings are different names, so the
 * pair is not offered again. Neither happens here - both post a decision and
 * the hook re-reads, so the row leaves the list rather than lingering.
 *
 * A pair where each spelling has its own folders behind it says so in the row:
 * that is why the panel asks instead of merging on its own. A viewer reads the
 * questions and gets no controls, exactly like the queue beneath it.
 */
export default function VocabularyProposals({
  enabled,
  canContribute,
  onUnauthorized,
  onDecided,
}: Props): React.ReactElement | null {
  const state = useVocabularyProposals({ enabled, onUnauthorized });
  const answer = React.useCallback(
    async (decision: Promise<boolean>): Promise<void> => {
      if (await decision) onDecided?.();
    },
    [onDecided],
  );
  if (!enabled) return null;

  const pairs = state.proposals === null ? [] : state.proposals.pairs;

  let body: React.ReactNode;
  if (state.loading) {
    body = (
      <p className="text-xs" aria-busy="true">
        Reading the suggested names…
      </p>
    );
  } else if (state.error !== null && state.proposals === null) {
    body = (
      <p className="text-xs text-danger" role="alert">
        {state.error}
      </p>
    );
  } else if (pairs.length === 0) {
    body = (
      <p className="text-xs text-subtle" data-vocabulary-pairs-empty="">
        No two names look like the same name right now.
      </p>
    );
  } else {
    body = (
      <ul className="list-none flex flex-col gap-3">
        {pairs.map(pair => (
          <li
            key={`${pair.kind}-${pair.names.join("|")}`}
            data-vocabulary-proposal={pair.kind}
            className="flex flex-col gap-2"
          >
            <div className="flex flex-col gap-0.5">
              {pair.names.map((name, index) => (
                <div key={name} className="flex flex-wrap items-baseline gap-2">
                  <span className="text-sm font-medium">{name}</span>
                  <span className="text-2xs text-subtle">
                    {carriedLine(pair.witnesses[index] ?? 0)}
                  </span>
                </div>
              ))}
            </div>
            <p className="text-xs">{pair.why}</p>
            {pair.both_witnessed_disjoint && (
              <p className="text-2xs text-subtle">
                Each spelling has its own folders behind it, so this one needs your call.
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-subtle">
                {wouldMoveLine(pair.would_move_rows, pair.would_move)}
              </span>
              {canContribute && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    {...disabledWithReason(state.busy ? BUSY_REASON : null)}
                    onClick={() => void answer(state.accept(pair))}
                  >
                    Accept
                  </Button>
                  <Button
                    size="sm"
                    variant="danger-ghost"
                    {...disabledWithReason(state.busy ? BUSY_REASON : null)}
                    onClick={() => void answer(state.refuse(pair))}
                  >
                    Never
                  </Button>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <Panel
      as="section"
      gap={3}
      aria-label="Possible duplicate names"
      data-vocabulary-proposals="true"
    >
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">Possible duplicate names</p>
        <p className="text-xs text-subtle">
          Two spellings of one name, each with its own rows behind it. Accept merges them into
          one name; Never keeps them apart.
        </p>
      </div>
      {state.actionError !== null && (
        <p className="text-xs text-danger" role="alert">
          {state.actionError}
        </p>
      )}
      {body}
    </Panel>
  );
}
