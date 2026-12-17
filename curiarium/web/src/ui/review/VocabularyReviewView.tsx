import React from "react";
import { ListPlus, Plus, Tags } from "lucide-react";

import { projectsHref } from "../../lib/route";
import type {
  VocabularyDecisionResult,
  VocabularyKind,
  VocabularyList,
  VocabularyOrder,
  VocabularyRow,
} from "../../lib/api/vocabulary";
import CardMenu, { type CardMenuSection } from "../asset-grid/CardMenu";
import Link from "../Link";
import OperationPanel from "../operations/OperationPanel";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import Empty from "../primitives/Empty";
import Field from "../primitives/Field";
import Panel from "../primitives/Panel";
import Segmented, { type SegmentedOption } from "../primitives/Segmented";
import ReviewQueueView from "./ReviewQueueView";
import VocabularyAddListDialog from "./VocabularyAddListDialog";
import VocabularyBulkBar from "./VocabularyBulkBar";
import VocabularyMergeForm from "./VocabularyMergeForm";
import VocabularyProposals from "./VocabularyProposals";
import { describeQueueCount } from "./useReviewCounts";
import { VOCABULARY_PAGE_SIZE, useVocabulary, type VocabularyState } from "./useVocabulary";
import {
  impactMeasuredSentence,
  impactSentence,
  rangeLine,
  selectAll,
  signpostHint,
  spellingSentence,
  staleNotice,
  staleReasonWords,
  toggle,
  visibleRows,
  witnessSentence,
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

const KIND_OPTIONS = [
  { id: "maker", label: "Makers" },
  { id: "system", label: "Systems" },
] as const;

const STATUS_OPTIONS = [
  { id: "suggested", label: "Suggested" },
  { id: "confirmed", label: "Confirmed" },
  { id: "rejected", label: "Rejected" },
] as const;

/** The three orders the route sorts by, in the order the control offers them. */
const ORDER_OPTIONS: readonly { id: VocabularyOrder; label: string }[] = [
  { id: "rank", label: "Rank" },
  { id: "impact", label: "Impact" },
  { id: "name", label: "Name" },
];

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

/**
 * How many names are waiting for a decision, in the only form paging allows: the
 * sum of the two per-kind suggested counts.
 *
 * It is the SERVER's tally, not a count of the rows in hand. A page holds a hundred
 * names out of a library of thousands, so `shown.filter(suggested).length` is a
 * number about this screenful - and a pill that disagrees with the queue behind it
 * is the one thing a count must not do. `kind_counts` is whole-library and
 * status-split for BOTH kinds, so this sum is exactly what the two tabs' pagers
 * add up to, and a reader can check it against the tab pills above the table.
 *
 * `counts.suggested` is NOT that number: it is the kind-blind tally the tab badge
 * in the shell reads, a second answer to the same question that a stale re-read
 * (or an operation's own report) can disagree with. One sum, one home.
 */
function waitingRowCount(list: VocabularyList): number {
  return list.kind_counts.maker.suggested + list.kind_counts.system.suggested;
}

/** The pager's total for one kind: the rows the current status filter pages
 *  through, as the server counted them. */
function pageTotal(list: VocabularyList, kind: VocabularyKind): number {
  return kind === "maker" ? list.totals.makers : list.totals.systems;
}

/**
 * The Impact cell: what confirming the name would move, in what order it was
 * ranked, and how old that number is.
 *
 * Under `order=rank` the STORED `rank_points` is printed, because that is the value
 * SQL sorted this page by. Printing the live signpost score there instead would let
 * the number and the order disagree the moment a lexicon edit landed before the
 * next suggestion run; the words beside it stay LIVE, so the operator reads both
 * the rank the page is actually in and the score this build would give the name
 * today. The other two orders print no rank, because the page is not in rank order
 * and a score would read as one.
 *
 * A page whose ranks were all stamped by the CURRENT lexicon prints them. The gate is
 * `rank.computed` (`_rank_envelope`), which counts rows whose `rank_stamp` IS the
 * current lexicon's stamp - NOT the route's own sort gate, `_has_rank_stamps`, which
 * sorts by `rank_points` as soon as ANY row has a non-empty stamp. So between a lexicon
 * edit and the next suggestion run the page IS rank-ordered and the labels are withheld:
 * a number whose stamp no longer matches the lexicon is exactly what the queue must not
 * present as current. On a migrated install every `rank_stamp` is `''`, the route serves
 * the 022 witness fallback sorted by `witness_rows`, and no label is printed either -
 * `Rank 0` there would be a rank the page was NOT sorted by, and "0" reads as a
 * measurement rather than as "never ranked".
 */
function ImpactCell({
  row,
  order,
  rankComputed,
}: {
  row: VocabularyRow;
  order: VocabularyOrder;
  /** Rows stamped by the CURRENT lexicon, from `list.rank.computed`. NOT "was this
   *  page sorted by rank" - the route sorts by `rank_points` as soon as any row has
   *  any stamp, so this can be 0 on a page that IS in rank order. */
  rankComputed: number;
}): React.ReactElement {
  const measured = impactMeasuredSentence(row);
  return (
    <td className="is-wrap">
      <div className="flex flex-col gap-0.5">
        <span>{impactSentence(row)}</span>
        {order === "rank" && rankComputed > 0 && (
          <span className="text-2xs text-subtle num" data-vocabulary-rank={row.rank_points}>
            {`Rank ${row.rank_points}`}
          </span>
        )}
        {/* The hint is secondary to the impact sentence, so it uses the same
            muted 2xs voice as the witness count above. */}
        <span className="text-2xs text-subtle" data-vocabulary-hint>
          {signpostHint(row)}
        </span>
        {/* The numbers above are a STORED measurement, so a row that no longer
            holds says when it was taken; the raw timestamp rides in the title
            rather than being replaced by a locale's rendering of it. */}
        {measured !== null && (
          <span
            className="text-2xs text-subtle"
            data-vocabulary-measured={row.impact.computed_at ?? ""}
            title={row.impact.computed_at ?? undefined}
          >
            {measured}
          </span>
        )}
      </div>
    </td>
  );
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
  const { kind, status, order } = state.query;
  const [selected, setSelected] = React.useState<number[]>([]);
  const [editing, setEditing] = React.useState<Editing | null>(null);
  const [renameValue, setRenameValue] = React.useState("");
  const [splitValue, setSplitValue] = React.useState("");
  const [addOpen, setAddOpen] = React.useState(false);
  const [addListOpen, setAddListOpen] = React.useState(false);
  const [addName, setAddName] = React.useState("");
  const [addMaker, setAddMaker] = React.useState("");

  // The page the server served, in the order it served it. There is no sort here
  // and must not be: SQL ordered by the column `order` names, over an index, and a
  // client sort of one page can only reorder the hundred rows it holds - which is
  // not the queue's order, and would print a different order than `order=rank`
  // claims on every page but the first.
  const rows = React.useMemo(
    () => (state.list === null ? [] : visibleRows(state.list, kind)),
    [state.list, kind],
  );
  const total = state.list === null ? 0 : pageTotal(state.list, kind);
  const range = rangeLine(state.list, kind);
  const stale = state.list === null ? null : staleNotice(state.list);
  const rankComputed = state.list === null ? 0 : state.list.rank.computed;
  const staleWhy = state.list === null ? "" : staleReasonWords(state.list.impact.stale_reasons);
  const pageOffset = state.list === null ? 0 : state.list.offset;
  // The served window, echoed by the route: the pager steps by the page size the
  // answer was cut with, never by a constant here that could disagree with it.
  const pageLimit =
    state.list !== null && state.list.limit > 0 ? state.list.limit : VOCABULARY_PAGE_SIZE;
  const hasPrev = pageOffset > 0;
  const hasNext = state.list !== null && pageOffset + rows.length < total;

  /**
   * A page change or a filter change is a different list, so a selection made on
   * the old one cannot survive it: the ids would name rows the operator can no
   * longer see, and a bulk decision would act on names behind their back.
   *
   * Keyed on the query the rows came from, and skipped on the first render - the
   * page the queue opened on is not a change.
   */
  const shownKey = `${kind}|${status}|${order}|${pageOffset}|${pageLimit}`;
  const lastKey = React.useRef(shownKey);
  React.useEffect(() => {
    if (lastKey.current === shownKey) return;
    lastKey.current = shownKey;
    setSelected([]);
    setEditing(null);
  }, [shownKey]);

  const selectedRows = rows.filter(row => selected.includes(row.id));
  const allSelected = rows.length > 0 && rows.every(row => selected.includes(row.id));
  const someSelected = rows.some(row => selected.includes(row.id));

  // Each kind's tab badge is that kind's own waiting count, from the same
  // `kind_counts` the header pill sums: the tab says "Makers 412", the pill says
  // "1,283 awaiting", and a reader can add the two tabs up and get the pill. A
  // badge of `totals` could not do that - the unserved kind's total is 0 by
  // design - and a badge counted off `rows` would be the page, not the kind.
  const kindCounts = state.list === null ? null : state.list.kind_counts;
  const kindOptions: SegmentedOption[] = KIND_OPTIONS.map(option => ({
    ...option,
    count: kindCounts === null ? null : kindCounts[option.id].suggested,
  }));

  // The three controls drive the REQUEST: each one is a `setQuery`, and the hook
  // resets the page in the same state update, so the queue never asks for page
  // five of a filter that holds three pages.
  const chooseKind = (next: string): void => {
    state.setQuery({ kind: next === "system" ? "system" : "maker" });
  };
  const chooseStatus = (next: string): void => {
    state.setQuery({ status: next === "confirmed" || next === "rejected" ? next : "suggested" });
  };
  const chooseOrder = (next: string): void => {
    const picked = ORDER_OPTIONS.find(option => option.id === next);
    if (picked !== undefined) state.setQuery({ order: picked.id });
  };
  const goToPage = (offset: number): void => {
    state.setQuery({ offset: Math.max(0, offset) });
  };

  const startEditing = (row: VocabularyRow, mode: Editing["mode"]): void => {
    setEditing({ id: row.id, mode });
    // Merge is NOT seeded with the row's own name: a row is never its own merge
    // target, so the picker starts empty and the operator names a different row.
    if (mode === "rename") setRenameValue(row.canonical_name);
    if (mode === "split") setSplitValue(row.aliases.length > 0 ? row.aliases.join(", ") : "");
  };

  const closeEditing = (): void => setEditing(null);

  /**
   * The queue's one decision door. Resolves the server's answer, or null when
   * the decision failed - the bulk-add dialog reports what a paste did, while
   * every other caller only cares that it worked. A success clears the selection
   * and any row form, because both named rows this decision just moved.
   */
  const decide = async (
    decision: Parameters<VocabularyState["decide"]>[0],
  ): Promise<VocabularyDecisionResult | null> => {
    const result = await state.decide(decision);
    if (result === null) return null;
    setSelected([]);
    setEditing(null);
    return result;
  };

  const confirmSelected = (): void => {
    if (selectedRows.length === 0) return;
    void decide({ action: "confirm", kind, ids: selectedRows.map(row => row.id) });
  };
  const rejectSelected = (): void => {
    if (selectedRows.length === 0) return;
    void decide({ action: "reject", kind, ids: selectedRows.map(row => row.id) });
  };

  const submitRename = (row: VocabularyRow): void => {
    const name = renameValue.trim();
    if (name === "") return;
    void decide({ action: "rename", kind, id: row.id, canonical_name: name });
  };
  // The picker resolved a real target row, so the decision names both ids in
  // source-then-target order and posts the target's own spelling as canonical.
  const mergeInto = (row: VocabularyRow, target: VocabularyRow): void => {
    void decide({
      action: "merge",
      kind,
      ids: [row.id, target.id],
      canonical_name: target.canonical_name,
    });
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

  // The pill tells the kind-blind truth it always did - how many names are waiting
  // for a decision - and takes it from the server, because a page cannot count a
  // library. It is the sum of the two per-kind suggested counts: `waitingRowCount`
  // is what the two tabs' pagers add up to and what a reader can check against the
  // tab pills, while `counts.suggested` is the shell's own kind-blind tally and
  // `shown.length` is a number about this screenful. A pill that disagrees with the
  // table under it is the one thing a count must not do; the only form paging
  // allows that rule to keep is a count the pager below it also agrees with.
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
  } else if (state.list !== null && total === 0) {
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
                      {/* Only a SUGGESTED row's stored name is a suggestion; a
                          confirmed row's spelling is the operator's own choice. */}
                      {row.status === "suggested" && row.canonical_name !== row.name && (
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
                      <li key={`${evidence.kind}-${index}`}>{witnessSentence(evidence)}</li>
                    ))}
                  </ul>
                </td>
                <ImpactCell row={row} order={order} rankComputed={rankComputed} />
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
                      {editing.mode === "merge" ? (
                        <VocabularyMergeForm
                          row={row}
                          busy={state.busy}
                          onMerge={target => mergeInto(row, target)}
                          onCancel={closeEditing}
                        />
                      ) : (
                        <>
                          {editing.mode === "rename" && (
                            <Field
                              label="Canonical name"
                              value={renameValue}
                              onChange={event => setRenameValue(event.target.value)}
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
                                else submitSplit(row);
                              }}
                            >
                              Save {editing.mode}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={closeEditing}>
                              Cancel
                            </Button>
                          </div>
                        </>
                      )}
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
          options={kindOptions}
        />
        <Segmented
          aria-label="Status"
          value={status}
          onChange={chooseStatus}
          options={STATUS_OPTIONS}
        />
        <Segmented
          aria-label="Order"
          value={order}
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
        {canContribute && (
          // The bulk half of the same job: one name is the inline panel above,
          // a list is this door. The label names the kind on screen so two
          // queues' doors cannot be confused, and the icon is decorative.
          <Button size="sm" onClick={() => setAddListOpen(open => !open)}>
            <ListPlus className="h-4 w-4" aria-hidden="true" />
            {kind === "maker" ? "Add a list of makers..." : "Add a list of systems..."}
          </Button>
        )}
        {canContribute && status === "suggested" && (
          // The second door on the suggestion queue: re-derive what is WAITING
          // under the current rules. It is an OPERATION like every other write
          // (one confirm, one undo, the queue's own narration), and it sits in
          // the toolbar beside the filters because it acts on the whole queue
          // rather than on one row. The EMPTY state's door stays the suggestion
          // run's, which is the different job of looking for the first time.
          <OperationPanel
            workflow="vocabulary-rebuild"
            target=""
            canContribute={canContribute}
            variant="trigger"
            onChanged={() => void state.refresh()}
            onUnauthorized={onUnauthorized}
            dataPrefix="vocabulary-rebuild"
          />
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

      {/* The banner over the table, in the same notice voice as a failed read: the
          numbers in the rows are stored measurements, and this is the one sentence
          that says how current they are. The reasons are the title, so the banner
          stays a line the operator reads rather than a paragraph they skip. */}
      {stale !== null && (
        <p className="review-notice" data-vocabulary-stale title={staleWhy}>
          {stale}
        </p>
      )}

      {body}

      {/* The range line beside the pager, in the AuditLog idiom: the numbers are the
          SERVER's window and total, so they cannot disagree with the rows above. */}
      {state.list !== null && (
        <div className="flex flex-wrap items-center justify-between gap-3" data-vocabulary-pager>
          <span className="text-sm text-subtle num" title={range.title}>
            {range.text}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              {...disabledWithReason(hasPrev ? null : "This is the first page.")}
              onClick={() => goToPage(pageOffset - pageLimit)}
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              {...disabledWithReason(hasNext ? null : "This is the last page.")}
              onClick={() => goToPage(pageOffset + pageLimit)}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      {/* LAST in the tree: the dialog is the surface on top of everything the
          queue renders, and a viewer gets neither the door nor the dialog. */}
      {canContribute && addListOpen && (
        <VocabularyAddListDialog
          kind={kind}
          onDecide={decide}
          actionError={state.actionError}
          onClose={() => setAddListOpen(false)}
        />
      )}
    </ReviewQueueView>
  );
}
