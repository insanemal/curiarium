import React from "react";
import { Plus, Tags } from "lucide-react";

import { projectsHref } from "../../lib/route";
import type {
  VocabularyKind,
  VocabularyList,
  VocabularyRow,
  VocabularyStatus,
} from "../../lib/api/vocabulary";
import CardMenu, { type CardMenuSection } from "../asset-grid/CardMenu";
import Link from "../Link";
import OperationPanel from "../operations/OperationPanel";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import Empty from "../primitives/Empty";
import Field from "../primitives/Field";
import Panel from "../primitives/Panel";
import Segmented from "../primitives/Segmented";
import ReviewQueueView from "./ReviewQueueView";
import VocabularyBulkBar from "./VocabularyBulkBar";
import VocabularyProposals from "./VocabularyProposals";
import { describeQueueCount } from "./useReviewCounts";
import { useVocabulary, type VocabularyState } from "./useVocabulary";
import {
  evidenceKindSentence,
  impactSentence,
  selectAll,
  signpostHint,
  sortByHint,
  sortByImpact,
  sortByName,
  spellingSentence,
  toggle,
  visibleRows,
} from "./vocabularyRows";

type Props = {
  /**
   * The queue's state. App owns the hook (so the tab's badge reads the same
   * list), but the prop is optional: a caller that renders this view on its
   * own gets the hook here, armed on mount.
   */
  state?: VocabularyState;
  /** Decisions are CONTRIBUTE; a viewer reads the queue and gets no controls. */
  canContribute?: boolean;
  onUnauthorized?: () => void;
};

type Editing = {
  id: number;
  mode: "rename" | "merge" | "split";
};

type Order = "rank" | "impact" | "name";

const KIND_OPTIONS = [
  { id: "maker", label: "Makers" },
  { id: "system", label: "Systems" },
] as const;

const STATUS_OPTIONS = [
  { id: "suggested", label: "Suggested" },
  { id: "confirmed", label: "Confirmed" },
  { id: "rejected", label: "Rejected" },
] as const;

const ORDER_OPTIONS = [
  { id: "rank", label: "Rank" },
  { id: "impact", label: "Impact" },
  { id: "name", label: "Name" },
] as const;

function selectionCountLine(count: number): string {
  return `${count} ${count === 1 ? "name" : "names"} selected`;
}

/**
 * What an empty Suggested tab is allowed to say, and the one thing that decides
 * it: `suggestion_run`.
 *
 * "Nothing proposed" is TWO facts and they need different sentences. Before a
 * whole-library suggestion run the queue is empty because NOBODY HAS ASKED, so
 * the screen points at the action; after one it is empty because the Curator
 * LOOKED and found nothing to propose, and offering the same button again would
 * suggest the first run had failed. `null` is the server's "never run", and it
 * is the only value that offers the action.
 *
 * A scoped run leaves the marker alone (the server only writes it for the whole
 * library), which is why `suggestion_run === null` can coexist with rows that a
 * folder-scoped run added: the question "has the whole library been asked" is
 * still open, and the sentence says so.
 */
function suggestionRunSentence(list: VocabularyList): string {
  return list.suggestion_run == null
    ? "The Curator has not completed a whole-library suggestion run yet."
    : "The Curator has looked; no suggestions are waiting.";
}

/** The cost, in the operator's words: a suggestion run reads rows, not storage. */
const SUGGEST_COST =
  "Reads cached folder, file and project names. It does not scan storage or open archives.";

/**
 * The five steps from a fresh install to a placed project, in order.
 *
 * It is a list of what happens NEXT rather than a feature tour: an empty queue is
 * the first thing a new install shows, and "where does anything come from" is
 * the only question it can honestly answer on its own. The last step is a link
 * because it leaves this screen, and a reader who has confirmed names should be
 * able to act on that without hunting through the sidebar.
 */
function VocabularyGuide(): React.ReactElement {
  return (
    <ol className="review-guide" data-vocabulary-guide>
      <li>Scan the library.</li>
      <li>The Curator measures it.</li>
      <li>Suggestions appear here.</li>
      <li>Confirm makers and systems.</li>
      <li>
        <Link to={projectsHref()}>Move projects under their makers</Link>
      </li>
    </ol>
  );
}

/** How many names are waiting for a decision, counted off the rows themselves:
 *  both kinds, `suggested` only - the same set the `counts` field summarises. */
function waitingRowCount(list: VocabularyList): number {
  return [...list.makers, ...list.systems].filter(row => row.status === "suggested").length;
}

/** The rows of one kind, whatever their status, for selection lookups. */
function allRowsOf(list: VocabularyState["list"], kind: VocabularyKind): VocabularyRow[] {
  if (list === null) return [];
  return kind === "maker" ? list.makers : list.systems;
}

/**
 * The kebab's items: the three ways to change a name in one unlabelled group,
 * then `Reject` alone and danger-marked, so the destructive action is never read
 * as a fourth edit. `Confirm` is NOT here - it stays in the cell as the row's
 * primary intent.
 */
function rowMenuSections(
  row: VocabularyRow,
  onEdit: (row: VocabularyRow, mode: Editing["mode"]) => void,
  onReject: (row: VocabularyRow) => void,
): CardMenuSection[] {
  return [
    {
      items: [
        { label: "Rename", onSelect: () => onEdit(row, "rename") },
        { label: "Merge", onSelect: () => onEdit(row, "merge") },
        { label: "Split", onSelect: () => onEdit(row, "split") },
      ],
    },
    { items: [{ label: "Reject", onSelect: () => onReject(row), danger: true }] },
  ];
}

/** The view with its own hook: the standalone entry point. App passes its
 *  own state instead, so the tab badge and the rows read one list. */
function SelfLoadingVocabularyView({
  canContribute = false,
  onUnauthorized,
}: Omit<Props, "state">): React.ReactElement {
  const state = useVocabulary({ enabled: true, onUnauthorized });
  return (
    <VocabularyQueueBody
      state={state}
      canContribute={canContribute}
      onUnauthorized={onUnauthorized}
    />
  );
}

/**
 * The Makers & Systems review queue.
 *
 * Two kinds, a status filter, and one row per name the Curator proposed. Every
 * decision is the same one POST, followed by the hook's re-read, so a confirmed
 * row leaves the Suggested filter rather than lingering as a stale copy. The
 * bulk bar and every row control are CONTRIBUTE-only; a viewer still reads the
 * names, their evidence and their impact.
 */
export default function VocabularyReviewView({
  state,
  canContribute = false,
  onUnauthorized,
}: Props): React.ReactElement {
  if (state !== undefined) {
    return (
      <VocabularyQueueBody
        state={state}
        canContribute={canContribute}
        onUnauthorized={onUnauthorized}
      />
    );
  }
  return (
    <SelfLoadingVocabularyView
      canContribute={canContribute}
      onUnauthorized={onUnauthorized}
    />
  );
}

function VocabularyQueueBody({
  state,
  canContribute,
  onUnauthorized,
}: {
  state: VocabularyState;
  canContribute: boolean;
  onUnauthorized?: () => void;
}): React.ReactElement {
  const [kind, setKind] = React.useState<VocabularyKind>("maker");
  const [status, setStatus] = React.useState<VocabularyStatus>("suggested");
  const [order, setOrder] = React.useState<Order | null>(null);
  const [selected, setSelected] = React.useState<number[]>([]);
  const [editing, setEditing] = React.useState<Editing | null>(null);
  const [renameValue, setRenameValue] = React.useState("");
  const [mergeValue, setMergeValue] = React.useState("");
  const [splitValue, setSplitValue] = React.useState("");
  const [addOpen, setAddOpen] = React.useState(false);
  const [addName, setAddName] = React.useState("");
  const [addMaker, setAddMaker] = React.useState("");

  // Rank is the SUGGESTED tab's default because that is the tab where the noise
  // lives; once the operator picks an order explicitly, that choice sticks.
  const activeOrder: Order = order ?? (status === "suggested" ? "rank" : "impact");

  const rows = React.useMemo(() => {
    if (state.list === null) return [];
    const shown = visibleRows(state.list, kind, status);
    if (activeOrder === "rank") return sortByHint(shown);
    if (activeOrder === "name") return sortByName(shown);
    return sortByImpact(shown);
  }, [state.list, kind, status, activeOrder]);
  const kindRows = React.useMemo(() => allRowsOf(state.list, kind), [state.list, kind]);
  const selectedRows = kindRows.filter(row => selected.includes(row.id));
  const allSelected = rows.length > 0 && rows.every(row => selected.includes(row.id));
  const someSelected = rows.some(row => selected.includes(row.id));

  // A kind or status change is a different list, so a selection made on the old
  // one cannot survive it: bulk decisions name exactly one kind.
  const chooseKind = (next: string): void => {
    setKind(next === "system" ? "system" : "maker");
    setSelected([]);
    setEditing(null);
  };
  const chooseStatus = (next: string): void => {
    setStatus(next === "confirmed" || next === "rejected" ? next : "suggested");
    setSelected([]);
    setEditing(null);
  };
  const chooseOrder = (next: string): void => {
    const picked = ORDER_OPTIONS.find(option => option.id === next);
    if (picked !== undefined) setOrder(picked.id);
  };

  const startEditing = (row: VocabularyRow, mode: Editing["mode"]): void => {
    setEditing({ id: row.id, mode });
    if (mode === "rename") setRenameValue(row.canonical_name);
    if (mode === "merge") setMergeValue(row.canonical_name);
    if (mode === "split") setSplitValue(row.aliases.length > 0 ? row.aliases.join(", ") : "");
  };

  const closeEditing = (): void => setEditing(null);

  const decide = async (decision: Parameters<VocabularyState["decide"]>[0]): Promise<void> => {
    const ok = await state.decide(decision);
    if (!ok) return;
    setSelected([]);
    setEditing(null);
  };

  const confirmSelected = (): void => {
    if (selected.length === 0) return;
    void decide({ action: "confirm", kind, ids: [...selected] });
  };
  const rejectSelected = (): void => {
    if (selected.length === 0) return;
    void decide({ action: "reject", kind, ids: [...selected] });
  };

  const submitRename = (row: VocabularyRow): void => {
    const name = renameValue.trim();
    if (name === "") return;
    void decide({ action: "rename", kind, id: row.id, canonical_name: name });
  };
  const submitMerge = (row: VocabularyRow): void => {
    const name = mergeValue.trim();
    if (name === "") return;
    void decide({ action: "merge", kind, ids: [row.id], canonical_name: name });
  };
  const submitSplit = (row: VocabularyRow): void => {
    const names = splitValue
      .split(",")
      .map(name => name.trim())
      .filter(name => name !== "");
    if (names.length === 0) return;
    void decide({ action: "split", kind, id: row.id, names });
  };
  const submitAdd = (): void => {
    const name = addName.trim();
    if (name === "") return;
    const maker = addMaker.trim() === "" ? null : addMaker.trim();
    void decide({
      action: "add",
      kind,
      canonical_name: name,
      aliases: [],
      ...(kind === "system" ? { maker } : {}),
    });
    setAddName("");
    setAddMaker("");
    setAddOpen(false);
  };

  const confirmRow = (row: VocabularyRow): void => {
    void decide({ action: "confirm", kind, ids: [row.id] });
  };
  const rejectRow = (row: VocabularyRow): void => {
    void decide({ action: "reject", kind, ids: [row.id] });
  };

  // The pill counts the rows that are waiting RIGHT NOW, derived from the rows
  // themselves. `counts.suggested` is not that number: it is the server's tally
  // for the whole queue and it can disagree with the rows on the wire (a filter,
  // a stale re-read, a count from an operation's own report), and a pill that
  // disagrees with the table under it is the one thing a count must not do.
  const count = state.list === null ? null : waitingRowCount(state.list);

  const notices = (
    <>
      {state.error !== null && state.list !== null && (
        <p className="review-notice">
          {state.error} The list below is the last one we could read.
        </p>
      )}
      {state.actionError !== null && (
        <p className="review-notice" role="alert">
          {state.actionError}
        </p>
      )}
      {state.undoResult !== null && (
        <p className="review-notice" role="status">
          {`Restored ${state.undoResult.restored} ${state.undoResult.restored === 1 ? "row" : "rows"}.`}
          {state.undoResult.skipped.length > 0 &&
            ` ${state.undoResult.skipped.length} could not be restored.`}
        </p>
      )}
    </>
  );

  let body: React.ReactNode;
  if (state.loading) {
    body = (
      <p className="review-loading" aria-busy="true">
        Loading the Curator's vocabulary…
      </p>
    );
  } else if (state.error !== null && state.list === null) {
    body = (
      <div className="review-error" role="alert">
        <p>{state.error}</p>
        <Button size="sm" onClick={() => void state.refresh()}>
          Try again
        </Button>
      </div>
    );
  } else if (state.list !== null && rows.length === 0) {
    const noun = kind === "maker" ? "makers" : "systems";
    // "Not looked yet" and "looked, nothing found" are the same empty table and two
    // different facts, so the Suggested tab says which one it is showing and offers
    // the run only in the first case. `status === "suggested"` is the tab the
    // question is about: Confirmed and Rejected are empty because of what the
    // operator decided, not because of what the Curator has been asked.
    const notRun = state.list.suggestion_run == null;
    const offerRun = canContribute && status === "suggested" && notRun;
    body = (
      <Empty icon={Tags} title={`No ${status} ${noun}`}>
        <p>
          {status === "suggested"
            ? suggestionRunSentence(state.list)
            : "Nothing here yet: no name has reached this status."}
        </p>
        {status === "suggested" && <VocabularyGuide />}
        {offerRun && <p className="text-sm text-muted">{SUGGEST_COST}</p>}
        {offerRun && (
          // The run is an OPERATION, not a request: it walks the cached rows, writes
          // `suggested` rows and shows up in the queue like every other door. The
          // panel owns the plan, the double-submit guard and the progress narration.
          <OperationPanel
            workflow="vocabulary-suggest"
            target=""
            canContribute={canContribute}
            variant="trigger"
            onChanged={() => void state.refresh()}
            onUnauthorized={onUnauthorized}
            dataPrefix="vocabulary-suggest"
          />
        )}
      </Empty>
    );
  } else if (state.list !== null) {
    body = (
      <table className="table" data-vocabulary-table>
        <thead>
          <tr>
            {canContribute && <th scope="col" className="fit" />}
            <th scope="col" className="fit">Name</th>
            <th scope="col">Evidence</th>
            <th scope="col">Impact</th>
            <th scope="col" className="fit">Status</th>
            {canContribute && <th scope="col" className="fit">Actions</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <React.Fragment key={row.id}>
              <tr data-vocabulary-row={row.id}>
                {canContribute && (
                  <td className="fit">
                    <input
                      type="checkbox"
                      aria-label={`Select ${row.name}`}
                      checked={selected.includes(row.id)}
                      onChange={() => setSelected(ids => toggle(ids, row.id))}
                    />
                  </td>
                )}
                <td className="is-name">
                  <div className="flex flex-col gap-0.5">
                    <span className="n" title={row.canonical_name}>
                      {spellingSentence(row)}
                      {row.canonical_name !== row.name && (
                        <span className="opacity-70"> (suggested as {row.name})</span>
                      )}
                    </span>
                    <span className="text-2xs" style={{ color: "var(--mv-text-subtle)" }}>
                      {row.witness_rows === 1
                        ? "1 row carries this name"
                        : `${row.witness_rows} rows carry this name`}
                      {row.kind === "system" && row.maker !== null
                        ? ` · published by ${row.maker}`
                        : ""}
                    </span>
                  </div>
                </td>
                <td className="is-wrap">
                  <ul className="list-none">
                    {row.evidence.map((evidence, index) => (
                      <li key={`${evidence.kind}-${index}`}>{evidenceKindSentence(evidence)}</li>
                    ))}
                  </ul>
                </td>
                <td className="is-wrap">
                  <div className="flex flex-col gap-0.5">
                    <span>{impactSentence(row)}</span>
                    {/* The hint is secondary to the impact sentence, so it uses
                        the same muted 2xs voice as the witness count above. */}
                    <span className="text-2xs text-subtle" data-vocabulary-hint>
                      {signpostHint(row)}
                    </span>
                  </div>
                </td>
                <td className="fit">
                  <span className="chip is-on">{row.status}</span>
                </td>
                {canContribute && (
                  <td className="fit">
                    {/* ONE line, and only TWO controls: `Confirm` is the row's
                        primary intent, and the edits that open a form (or the
                        destructive Reject) live behind the kebab. Five stacked
                        buttons per row made reviewing expensive in exactly the
                        way the queue exists to avoid. */}
                    <div className="flex flex-nowrap items-center gap-1.5">
                      <Button
                        size="sm"
                        {...disabledWithReason(state.busy ? "Another decision is in progress" : null)}
                        onClick={() => confirmRow(row)}
                      >
                        Confirm
                      </Button>
                      <CardMenu
                        label={`More actions for ${row.name}`}
                        sections={rowMenuSections(row, startEditing, rejectRow)}
                        {...disabledWithReason(state.busy ? "Another decision is in progress" : null)}
                      />
                    </div>
                  </td>
                )}
              </tr>
              {editing !== null && editing.id === row.id && (
                <tr data-vocabulary-form={editing.mode}>
                  <td colSpan={canContribute ? 7 : 5}>
                    <Panel gap={2}>
                      {editing.mode === "rename" && (
                        <Field
                          label="Canonical name"
                          value={renameValue}
                          onChange={event => setRenameValue(event.target.value)}
                        />
                      )}
                      {editing.mode === "merge" && (
                        <Field
                          label="Canonical name for the merge"
                          value={mergeValue}
                          onChange={event => setMergeValue(event.target.value)}
                        />
                      )}
                      {editing.mode === "split" && (
                        <Field
                          label="Names, comma separated"
                          value={splitValue}
                          onChange={event => setSplitValue(event.target.value)}
                        />
                      )}
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            if (editing.mode === "rename") submitRename(row);
                            else if (editing.mode === "merge") submitMerge(row);
                            else submitSplit(row);
                          }}
                        >
                          Save {editing.mode}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={closeEditing}>
                          Cancel
                        </Button>
                      </div>
                    </Panel>
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    );
  }

  return (
    <ReviewQueueView
      title="Makers & Systems"
      explanation="Names the Curator proposed for makers and systems, with the evidence behind each one. Nothing changes until you confirm, rename, merge, split or reject."
      count={count}
      countSuffix="awaiting"
      countTitle={describeQueueCount("vocabulary", count)}
      lastRefreshedAt={state.lastRefreshedAt}
      onRefresh={() => void state.refresh()}
      refreshing={state.refreshing || state.busy}
      notices={notices}
    >
      <div className="review-toolbar">
        <Segmented
          aria-label="Kind"
          value={kind}
          onChange={chooseKind}
          options={KIND_OPTIONS}
        />
        <Segmented
          aria-label="Status"
          value={status}
          onChange={chooseStatus}
          options={STATUS_OPTIONS}
        />
        <Segmented
          aria-label="Order"
          value={activeOrder}
          onChange={chooseOrder}
          options={ORDER_OPTIONS}
        />
        {canContribute && (
          <Button
            size="sm"
            onClick={() => setAddOpen(open => !open)}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add a name
          </Button>
        )}
      </div>

      {canContribute && addOpen && (
        <Panel gap={2} data-vocabulary-add="true">
          <Field
            label="Name"
            value={addName}
            onChange={event => setAddName(event.target.value)}
            placeholder={kind === "maker" ? "Grimhollow Forge" : "Grimhollow Forge MK2"}
          />
          {kind === "system" && (
            <Field
              label="Maker (optional)"
              value={addMaker}
              onChange={event => setAddMaker(event.target.value)}
            />
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" {...disabledWithReason(addName.trim() === "" ? "Enter a name first" : null)} onClick={submitAdd}>
              Add name
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
          </div>
        </Panel>
      )}

      {status === "suggested" && (
        <VocabularyProposals
          enabled
          canContribute={canContribute}
          onUnauthorized={onUnauthorized}
          onDecided={() => void state.refresh()}
        />
      )}

      {canContribute && (
        <div className="review-toolbar">
          <label className="text-sm flex items-center gap-2">
            <input
              type="checkbox"
              checked={allSelected}
              ref={element => {
                if (element) element.indeterminate = !allSelected && someSelected;
              }}
              onChange={() => setSelected(ids => selectAll(rows, ids))}
            />
            Select all shown
          </label>
        </div>
      )}

      <VocabularyBulkBar
        canContribute={canContribute}
        selected={selectedRows}
        actionsLocked={state.busy}
        lastBatch={state.lastBatch}
        onConfirm={confirmSelected}
        onReject={rejectSelected}
        onUndo={() => void state.undo()}
        onClearSelection={() => setSelected([])}
        selectionCount={selectionCountLine(selectedRows.length)}
      />

      {body}
    </ReviewQueueView>
  );
}
