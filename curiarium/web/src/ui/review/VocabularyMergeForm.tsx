// The merge picker: pick the OTHER name this row should merge into.
//
// The read is the queue's own route, asked status by status (confirmed first,
// then suggested) so the candidate list is the whole library's names of this
// kind rather than the page the table happens to hold. A merge is irreversible
// from the operator's side - the server folds two rows into one - so the form
// says exactly who survives, what alias is kept, and which count is NOT summed
// before Save can act.

import React, { type ReactElement } from "react";

import {
  fetchVocabulary,
  type VocabularyKind,
  type VocabularyList,
  type VocabularyRow,
  type VocabularyStatus,
} from "../../lib/api/vocabulary";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import Field from "../primitives/Field";
import {
  MERGE_OWN_NAME_REASON,
  MERGE_SHOWN_LIMIT,
  mergeCandidates,
  mergeFiltered,
  mergeListingSentence,
  mergeOutcome,
  mergeOwnName,
  mergeSaveReason,
  mergeShownNote,
  resolveMergeTarget,
  unknownTargetSentence,
  visibleRows,
} from "./vocabularyRows";

type Props = {
  /** The SOURCE row the kebab was used on: the name that may disappear. */
  row: VocabularyRow;
  /** Another decision is in progress, so every mutating control is locked. */
  busy: boolean;
  onMerge: (target: VocabularyRow) => void;
  onCancel: () => void;
};

/** The route's own cap on one page of the queue. */
const MERGE_READ_PAGE = 500;

/** The most rows one status read may accumulate: two pages, so the picker makes
 *  at most four GET calls (two per status) before it is showing a window. */
const MERGE_READ_CAP = 1000;

/** The statuses the picker reads, in the order it lists them: a confirmed name
 *  is the strongest merge target, so it is offered first. */
const MERGE_READ_STATUSES: readonly VocabularyStatus[] = ["confirmed", "suggested"];

type StatusRead = { rows: VocabularyRow[]; total: number };

function pageTotal(list: VocabularyList, kind: VocabularyKind): number {
  return kind === "maker" ? list.totals.makers : list.totals.systems;
}

/** One status's rows of this kind, paged up to `MERGE_READ_CAP`. `total` is the
 *  server's whole-library count for that status and kind, echoed from the read. */
async function readStatus(kind: VocabularyKind, status: VocabularyStatus): Promise<StatusRead> {
  const rows: VocabularyRow[] = [];
  let total = 0;
  while (rows.length < MERGE_READ_CAP) {
    const list = await fetchVocabulary({
      kind,
      status,
      order: "name",
      limit: MERGE_READ_PAGE,
      offset: rows.length,
    });
    const page = visibleRows(list, kind);
    total = pageTotal(list, kind);
    rows.push(...page);
    if (page.length < MERGE_READ_PAGE) break;
  }
  return { rows: rows.slice(0, MERGE_READ_CAP), total };
}

function readErrorText(err: unknown): string {
  if (err instanceof Error && err.message.trim() !== "") return err.message;
  return "Failed to read the names.";
}

/** Why Save cannot act, in precedence order: another decision, a failed read, a
 *  read still in flight, then the field's own rule. */
function saveBlockReason(
  busy: boolean,
  readError: string | null,
  reading: boolean,
  row: VocabularyRow,
  candidates: readonly VocabularyRow[],
  typed: string,
): string | null {
  if (busy) return "Another decision is in progress";
  if (readError !== null) return readError;
  if (reading) return "Waiting for the names to load.";
  return mergeSaveReason(row, candidates, typed);
}

/** The muted annotation beside a candidate's name: its status and its count. */
function candidateNote(candidate: VocabularyRow): string {
  const rows = candidate.witness_rows === 1 ? "1 row" : `${candidate.witness_rows} rows`;
  return `${candidate.status} · ${rows}`;
}

export default function VocabularyMergeForm({
  row,
  busy,
  onMerge,
  onCancel,
}: Props): ReactElement {
  const [candidates, setCandidates] = React.useState<VocabularyRow[]>([]);
  const [read, setRead] = React.useState(0);
  const [total, setTotal] = React.useState(0);
  const [reading, setReading] = React.useState(true);
  const [readError, setReadError] = React.useState<string | null>(null);
  const [typed, setTyped] = React.useState("");
  const [open, setOpen] = React.useState(true);
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const [reloadToken, setReloadToken] = React.useState(0);

  const listId = React.useId();
  // Re-armed on every run: StrictMode invokes the effect twice, and the cleanup
  // of the first run must not leave the second run's answer unmounted.
  const live = React.useRef(true);

  React.useEffect(() => {
    live.current = true;
    let current = true;
    async function run(): Promise<void> {
      setReading(true);
      setReadError(null);
      try {
        const reads: StatusRead[] = [];
        for (const status of MERGE_READ_STATUSES) {
          reads.push(await readStatus(row.kind, status));
        }
        if (!live.current || !current) return;
        const rows = reads.flatMap(result => result.rows);
        setCandidates(mergeCandidates(rows, row));
        setRead(reads.reduce((sum, result) => sum + result.rows.length, 0));
        setTotal(reads.reduce((sum, result) => sum + result.total, 0));
        setReading(false);
      } catch (err) {
        if (!live.current || !current) return;
        setCandidates([]);
        setRead(0);
        setTotal(0);
        setReadError(readErrorText(err));
        setReading(false);
      }
    }
    void run();
    return () => {
      current = false;
      live.current = false;
    };
  }, [row, reloadToken]);

  const reload = (): void => setReloadToken(token => token + 1);

  const readSucceeded = readError === null && !reading;
  const matched = React.useMemo(
    () => mergeFiltered(candidates, typed),
    [candidates, typed],
  );
  const shown = matched.slice(0, MERGE_SHOWN_LIMIT);
  const target = resolveMergeTarget(candidates, typed);
  const ownName = mergeOwnName(row, typed);
  const showList = open && readSucceeded && shown.length > 0;
  const shownNote = showList ? mergeShownNote(shown.length, matched.length) : null;
  const saveReason = saveBlockReason(busy, readError, reading, row, candidates, typed);
  const outcome = target === null ? [] : mergeOutcome(row, target);
  const typedNameUnresolved = target === null && typed.trim() !== "" && readSucceeded;

  function optionId(candidateId: number): string {
    return `${listId}-option-${candidateId}`;
  }

  function pick(candidate: VocabularyRow): void {
    setTyped(candidate.canonical_name);
    setOpen(false);
    setActiveIndex(-1);
  }

  function handleChange(event: React.ChangeEvent<HTMLInputElement>): void {
    setTyped(event.target.value);
    setOpen(true);
    setActiveIndex(-1);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (shown.length === 0) return;
      setOpen(true);
      setActiveIndex(index => (index + 1 >= shown.length ? 0 : index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (shown.length === 0) return;
      setOpen(true);
      setActiveIndex(index => (index <= 0 ? shown.length - 1 : index - 1));
    } else if (event.key === "Enter") {
      if (showList && activeIndex >= 0 && activeIndex < shown.length) {
        event.preventDefault();
        pick(shown[activeIndex]);
      }
    } else if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        setOpen(false);
        setActiveIndex(-1);
      }
    }
  }

  const activeDescendant =
    showList && activeIndex >= 0 && activeIndex < shown.length
      ? optionId(shown[activeIndex].id)
      : undefined;

  return (
    <div className="flex flex-col gap-2">
      <Field
        label="Merge into"
        value={typed}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={showList ? listId : undefined}
        aria-activedescendant={activeDescendant}
      />

      {readError !== null && (
        <div className="flex flex-col gap-2">
          <p className="review-notice">{readError}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={reload}>
              Try again
            </Button>
          </div>
        </div>
      )}

      {showList && (
        <ul role="listbox" id={listId} aria-label="Names to merge into" className="flex flex-col gap-0.5">
          {shown.map((candidate, index) => (
            <li
              key={candidate.id}
              id={optionId(candidate.id)}
              role="option"
              aria-selected={
                index === activeIndex || (target !== null && candidate.id === target.id)
              }
              className="flex cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1 hover:bg-panel-soft"
              onMouseDown={event => {
                event.preventDefault();
                pick(candidate);
              }}
              onClick={() => pick(candidate)}
            >
              {candidate.canonical_name}
              <span aria-hidden="true" className="text-2xs text-subtle">
                {candidateNote(candidate)}
              </span>
            </li>
          ))}
        </ul>
      )}

      {shownNote !== null && <p className="text-2xs text-subtle">{shownNote}</p>}

      {readSucceeded && (
        <p className="text-2xs text-subtle" data-vocabulary-merge-listing>
          {mergeListingSentence(read, total)}
        </p>
      )}

      {target !== null && (
        <div className="flex flex-col gap-1" data-vocabulary-merge-outcome>
          {outcome.map((sentence, index) =>
            sentence.startsWith("Note: ") ? (
              <p key={index} className="text-2xs text-subtle" data-vocabulary-merge-note>
                {sentence}
              </p>
            ) : (
              <p key={index}>{sentence}</p>
            ),
          )}
        </div>
      )}

      {typedNameUnresolved && ownName && (
        <p className="text-2xs text-subtle" data-vocabulary-merge-own>
          {MERGE_OWN_NAME_REASON}
        </p>
      )}

      {typedNameUnresolved && !ownName && (
        <p className="text-2xs text-subtle" data-vocabulary-merge-unknown>
          {unknownTargetSentence(typed, read, total)}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          {...disabledWithReason(saveReason)}
          onClick={() => {
            if (target !== null && saveReason === null) onMerge(target);
          }}
        >
          Save merge
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
