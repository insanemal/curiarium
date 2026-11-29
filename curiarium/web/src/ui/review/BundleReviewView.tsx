import React from "react";

import { ENRICH_MAX_KEYS, type BundleDetectItem } from "../../lib/api/bundles";
import type { ArchiveExtractResult } from "../../lib/api/imports";
import type { ResolvedTheme } from "../../lib/settings";
import ArchiveExtractDialog, { type ExtractTarget } from "../archive/ArchiveExtractDialog";
import BundleBulkBar, { visibilityToggle } from "./BundleBulkBar";
import BundleDetailPanel from "./BundleDetailPanel";
import { DuplicateArchivesPanel } from "./BundleQueueChrome";
import BundleQueueList from "./BundleQueueList";
import {
  activeShape,
  bulkEnrichNoneLine,
  canOfferEnrich,
  extractPathFor,
  headline,
  importMatches,
  importShapes,
  isArchiveOnly,
  isEnactable,
  matchesFilter,
  matchesVisibility,
  typedName,
  type BundleFilter,
} from "./bundleRows";
import {
  HIDDEN_COPY,
  HIDDEN_HINT,
  SETTLE_TIMEOUT_LINE,
  enrichActionLabel,
  hiddenReason,
  selectionCountLine,
  settlingLine,
  staleDismissalsLine,
  truncationLine,
} from "./bundleQueueCopy";
import ReviewQueueView from "./ReviewQueueView";
import ScanFidelityNotice from "./ScanFidelityNotice";
import type { BundleDetectState } from "./useBundleDetect";
import type { LibraryScanState } from "./useLibraryScan";
import { bundleBadgeCount, describeQueueCount } from "./useReviewCounts";

/** The archives the given rows can extract. `extractPathFor` is the one rule, so
 *  the dialog is never handed a row that has no door: a ready row's twin zip is
 *  provenance, not a target, and the helper answers null for it. */
function extractTargets(rows: BundleDetectItem[]): ExtractTarget[] {
  return rows.flatMap(row => {
    const path = extractPathFor(row);
    return path ? [{ path, label: row.title }] : [];
  });
}

type Props = {
  state: BundleDetectState;
  /** Writes (create, dismiss, extract) are CONTRIBUTE actions; a viewer reads. */
  canContribute: boolean;
  /** At least one project was created by this click, and the operator stays put.
   *
   *  App owns the project list, so a queue that creates a project without saying
   *  so leaves the sidebar and the project grid showing a list from before the
   *  click - the owner's "I have to refresh the whole thing". This is the same
   *  callback App already passes to `AssetGrid` and `ImportsReviewView`; the
   *  queue adds no mechanism of its own.
   */
  onProjectsChanged?: () => void;
  /** App's `handleFoldersChanged`. A split or a guided import creates folder
   *  rows and rewrites `storage_path`, so the sidebar tree must reload with the
   *  project list in the same commit. */
  onFoldersChanged?: () => void;
  /** Land on the one project this click created. */
  onProjectImported?: (projectId: string) => void;
  /** Only reaches the derived cover's renderer, which reads its colours from the
   *  `--mv-*` variables; App does not thread it yet, so light is the default. */
  theme?: ResolvedTheme;
  /** The shell's single read-only storage-scan instance, so a detection row can
   *  follow a scan without a second poller. */
  scan: LibraryScanState;
  /** The CONTRIBUTE rank (`canContribute` in App), the `library-scan` workflow's
   *  own level. Kept a separate prop so a mount can withhold the action even
   *  where the capability holds. */
  canScan: boolean;
  /** The shell's one change signal, so a scan submitted from a row is adopted by
   *  the active-work chip. */
  onScanChanged?: () => void;
  /** The shell's sign-out, forwarded to the split door the same way the hook
   *  that door replaced used to call it: a 401 mid-session still ends on a fresh
   *  sign-in instead of a sentence on an expired session. */
  onUnauthorized?: () => void;
};

/**
 * The bundle queue: one list on the left, the active row's details on the right,
 * and ONE kind of write.
 *
 * Nothing here creates a project directly any more. A create is the shared
 * operation surface, planned on press and submitted from the review, so this
 * container only holds the queue's own state: what is filtered, what is selected,
 * which row is active, and the per-row drafts an operator has typed.
 *
 * The container also owns the focus-restoration ladder (`lastIndexRef`,
 * `listHadFocusRef`, `asideHadFocusRef`, `queueRootRef`): a refetch can remove or
 * reorder the row that held the caret, and DOM removal fires no `focusout`, so
 * the only way to land on the row's successor is to remember where it was.
 */
export default function BundleReviewView({
  state,
  canContribute,
  scan,
  canScan,
  onScanChanged,
  onProjectsChanged,
  onFoldersChanged,
  onProjectImported,
  onUnauthorized,
  theme = "light",
}: Props) {
  const {
    report,
    loading,
    busy,
    error,
    showDismissed,
    setShowDismissed,
    showCreated,
    setShowCreated,
    refresh,
  } = state;

  // The split door and the guided panel have ONE completion signal, this
  // handler, and it bumps both versions in one commit. A split rewrites
  // `storage_path` and creates `Folder` rows in one server-side operation, so
  // the project list and the folder tree move together or not at all. Neither
  // door starts a scan, so no scan completion can fire for the same event.
  const handleArranged = React.useCallback((): void => {
    void refresh();
    onProjectsChanged?.();
    onFoldersChanged?.();
  }, [refresh, onProjectsChanged, onFoldersChanged]);

  // The create door's ONE completion signal. A landing and a bump are
  // alternatives: `onProjectImported` bumps the list itself, so bumping here too
  // would refetch the destination the operator just arrived at.
  const handleCreated = React.useCallback(
    (projectId: string | null): void => {
      // A create writes no folder rows - only a split or a guided import does -
      // so the tree is not bumped here.
      void refresh();
      if (projectId !== null) onProjectImported?.(projectId);
      else onProjectsChanged?.();
    },
    [refresh, onProjectImported, onProjectsChanged],
  );

  // The extract-and-create panel's ONE completion signal. An extraction writes a
  // new tree of files and (usually) one project, so the queue is re-walked and
  // the project list is bumped; an undo changes the same two things back. The
  // panel narrates its own run, so nothing here has a sentence to add.
  const handleArchiveCreated = React.useCallback((): void => {
    void refresh();
    onProjectsChanged?.();
  }, [refresh, onProjectsChanged]);

  const [filter, setFilter] = React.useState<BundleFilter>("all");
  const [selectedKeys, setSelectedKeys] = React.useState<string[]>([]);
  const [names, setNames] = React.useState<Record<string, string>>({});
  // Groups the operator took out of a compound row's project, per row key. A row
  // with nothing excluded has no entry at all: an empty list here would put
  // `exclude_groups: []` on the wire, which is not the same body as omitting it.
  const [excludedGroups, setExcludedGroups] = React.useState<Record<string, string[]>>({});
  // The shape each row is imported as, per row key, when the operator overrode
  // the recommendation. A row on its recommended shape has no entry at all, for
  // the same reason `excludedGroups` drops an empty list: storing the
  // recommendation would put `shape` on the wire for a choice nobody made.
  const [chosenShape, setChosenShape] = React.useState<Record<string, string>>({});
  const [activeKey, setActiveKey] = React.useState<string | null>(null);
  // Which row's guided panel is open, keyed by row AND shape: a stale key simply
  // stops matching, so a row or shape change closes the panel without an effect.
  const [guidedForKey, setGuidedForKey] = React.useState<string | null>(null);
  // One dialog serves every extraction door (the blocked-reason cell, Enter on a
  // zip-only row, the bulk bar). `returnKey` is the row to put focus back on when
  // it closes, so a keyboard user who pressed Enter is not dropped on <body>.
  const [extractRequest, setExtractRequest] = React.useState<{
    targets: ExtractTarget[];
    returnKey: string | null;
  } | null>(null);
  const [settling, setSettling] = React.useState<string | null>(null);
  const [settleTimedOut, setSettleTimedOut] = React.useState(false);

  // One gate on every MUTATING door in the queue: the three bulk doors, the
  // detail pane's create/dismiss/enrich, that pane's own extract action, the
  // blocked-reason cell and Enter on a zip-only row. The controls it leaves
  // alone cannot race a run: the filters, the reveal toggles, Refresh, `Select
  // all shown` / `Clear selection` and the typed-name and group-include inputs.
  const actionsLocked = busy;
  const rowRefs = React.useRef(new Map<string, HTMLDivElement>());
  // Where the active row sat before a refetch reordered or removed it. A key
  // survives a reorder; the remembered index is only the fallback for a row that
  // vanished, so the operator lands on whatever took its place.
  const lastIndexRef = React.useRef(0);
  // Whether the list owned focus a moment ago. Removing the focused row hands
  // focus to <body> before any effect can observe it, so `document.activeElement`
  // alone cannot tell us to put focus back.
  const listHadFocusRef = React.useRef(false);
  // The detail pane is the other door whose focused control can be removed by
  // the same settle refetch, so it needs the same memory.
  const asideHadFocusRef = React.useRef(false);
  // The landmark the empty-queue step of the focus ladder hands the caret to:
  // an emptied queue renders neither the listbox nor a row.
  const queueRootRef = React.useRef<HTMLElement | null>(null);

  const rows = React.useMemo(() => report?.bundles ?? [], [report]);
  // One fetch feeds both toggles, and the badge calls the same predicate on the
  // same array: this is what keeps the count and the list from drifting.
  const visible = React.useMemo(
    () => rows.filter(row => matchesVisibility(row, { showDismissed, showCreated })),
    [rows, showDismissed, showCreated],
  );
  const filtered = React.useMemo(
    () => visible.filter(row => matchesFilter(row, filter)),
    [visible, filter],
  );
  const selected = visible.filter(row => selectedKeys.includes(row.key));
  const extractableSelected = selected.filter(isArchiveOnly);
  // The bulk count, the bulk disabled state and the detail pane's door are one
  // predicate: `canOfferEnrich` is the single answer to "would this row be sent",
  // so a row the bar counts is a row the detail pane offers, and neither drifts.
  const enrichableSelected = selected.filter(canOfferEnrich);
  // Nothing sendable: the bar says why in the selected rows' own words. Each
  // row's sentence is decided by the predicates that refused its doors
  // (`enrichUnavailableLine`), and `bulkEnrichNoneLine` is what turns those
  // per-row lines into ONE bar sentence under two rules: it speaks ONE cause or
  // it stays silent, and it claims no door absent that the bar is itself holding
  // open.
  const enrichNoneLine =
    selected.length > 0 && enrichableSelected.length === 0 ? bulkEnrichNoneLine(selected) : null;
  const stale = report?.stale_dismissals ?? [];
  const activeRow = filtered.find(row => row.key === activeKey) ?? null;
  const activeShapeName = activeRow ? activeShape(activeRow, chosenShape[activeRow.key]) : "";
  // The row-and-shape identity the guided panel is opened under.
  const guidedKey = activeRow === null ? "" : `${activeRow.key}/${activeShapeName}`;

  // The active key, not an index: a refetch reorders rows and an index would
  // silently point at a different bundle after every mutation.
  React.useEffect(() => {
    const restoreFocus = listHadFocusRef.current || asideHadFocusRef.current;
    if (filtered.length === 0) {
      if (activeKey !== null) setActiveKey(null);
      // Neither the listbox nor the aside renders a row here, so the queue's own
      // region is the only honest home. Both flags are consumed: a later filter
      // chip that empties the list must not have its caret stolen by a flag left
      // standing.
      if (restoreFocus) {
        asideHadFocusRef.current = false;
        listHadFocusRef.current = false;
        queueRootRef.current?.focus();
      }
      return;
    }
    const index = filtered.findIndex(row => row.key === activeKey);
    if (index >= 0) {
      lastIndexRef.current = index;
      return;
    }
    const nextIndex = Math.min(lastIndexRef.current, filtered.length - 1);
    const nextKey = filtered[nextIndex].key;
    lastIndexRef.current = nextIndex;
    setActiveKey(nextKey);
    // The rows are already committed, so this focuses the replacement row before
    // the state update above re-renders it as the current one. The aside flag is
    // consumed here because removing the focused element fires no `focusout`, so
    // this is the only place that can clear a stale `true`; focusing the row
    // re-sets the list flag through its own focus event.
    if (restoreFocus) {
      asideHadFocusRef.current = false;
      rowRefs.current.get(nextKey)?.focus();
    }
  }, [filtered, activeKey]);

  const toggleSelection = (key: string) => {
    setSelectedKeys(prev =>
      prev.includes(key) ? prev.filter(item => item !== key) : [...prev, key],
    );
  };

  // `include` is the checkbox's own state, so the update is a function of what
  // the operator just asked for rather than of the list they saw a render ago.
  const toggleGroupExclusion = (key: string, name: string, include: boolean) => {
    setExcludedGroups(prev => {
      const others = (prev[key] ?? []).filter(item => item !== name);
      const next = include ? others : [...others, name];
      const draft = { ...prev };
      // Dropping the key, not storing `[]`: the create body must stay
      // byte-identical to the one that never mentions the field.
      if (next.length === 0) delete draft[key];
      else draft[key] = next;
      return draft;
    });
  };

  const chooseShape = (row: BundleDetectItem, shape: string) => {
    setChosenShape(prev => {
      const draft = { ...prev };
      const match = importMatches(row).find(entry => entry.shape === shape);
      // Drop the key only when the chosen RECOMMENDATION is enactable. That keeps
      // the original intent - an operator who looks at the chooser and leaves it
      // alone sends NO `shape`, so the create body stays byte-identical - while a
      // recommendation the server cannot enact is STORED: dropping it made
      // `activeShape` fall back to the first enactable shape, the radio snap back,
      // and the split door behind it unreachable (Mf-jsw5).
      if (shape === importShapes(row)[0] && match !== undefined && isEnactable(match)) {
        delete draft[row.key];
      } else {
        draft[row.key] = shape;
      }
      return draft;
    });
  };

  const dismissSelected = () => {
    void state.dismiss(selected.map(row => row.key), true);
  };

  // The server refuses more than `ENRICH_MAX_KEYS` keys per request, so the bulk
  // door sends the first ones in row order and its label says so
  // (`enrichSelectionLabel`).
  const enrichSelected = () => {
    const keys = enrichableSelected.slice(0, ENRICH_MAX_KEYS).map(row => row.key);
    if (keys.length > 0) void state.enrich(keys);
  };

  const openExtract = (targets: ExtractTarget[], returnKey: string | null) => {
    if (!canContribute || targets.length === 0) return;
    setSettleTimedOut(false);
    setExtractRequest({ targets, returnKey });
  };

  const closeExtract = () => {
    const key = extractRequest?.returnKey ?? null;
    setExtractRequest(null);
    if (key) rowRefs.current.get(key)?.focus();
  };

  const extractSelected = () => {
    openExtract(extractTargets(extractableSelected), activeKey);
  };

  // Shared by the dialog and the detail pane's own `ArchiveExtractAction`, so the
  // two doors cannot settle, or report, differently. `afterExtract` waits for the
  // library walk to register the extracted files and then refetches: the hook
  // owns the refetch, so this view never calls `refresh` for it.
  const handleExtracted = (results: ArchiveExtractResult[]) => {
    // `files > 0` is the direct test of "something was written": a junk-only
    // archive answers `files: 0` with `already_present: false`, so filtering on
    // `already_present` would report a no-write as an extraction.
    const written = results.filter(result => result.files > 0);
    if (written.length === 0) {
      // Nothing landed, so nothing will register: no notice, no wait.
      setSettling(null);
      setSettleTimedOut(false);
      return;
    }
    setSettleTimedOut(false);
    setSettling(settlingLine(results));
    void state
      .afterExtract(results)
      .then(outcome => {
        setSettleTimedOut(outcome === "timeout");
      })
      .catch(() => {
        // A failed settle is indistinguishable from a slow one to the operator,
        // and leaving it uncaught would be an unhandled rejection.
        setSettleTimedOut(true);
      })
      .finally(() => {
        setSettling(null);
      });
  };

  // The timeout line tells the operator to refresh once the scan finishes, so
  // acting on that advice has to clear it: a notice that outlives its own
  // instructions is a lie the next reader would believe.
  const refreshNow = () => {
    setSettling(null);
    setSettleTimedOut(false);
    void state.refresh();
  };

  const dismissActive = () => {
    if (activeRow) void state.dismiss([activeRow.key], !activeRow.dismissed);
  };

  // A re-check is a forced refetch of a page that already answered; a first pass
  // reads the page only to fill the empties. The two branches pass a different
  // argument count on purpose, so each door's call is what the hook and its
  // tests see.
  const enrichActive = () => {
    if (!activeRow) return;
    if (enrichActionLabel(activeRow) === "Re-check source page") {
      void state.enrich([activeRow.key], { refresh: true });
      return;
    }
    void state.enrich([activeRow.key]);
  };

  const showDismissedToggle = visibilityToggle("Show dismissed", showDismissed, setShowDismissed);
  const showCreatedToggle = visibilityToggle("Show created", showCreated, setShowCreated);

  const notices = (
    <>
      {report?.truncated && (
        <p className="review-notice">
          {/* The report's own array, not the filtered view: the shortfall this
              sentence names is the server's `limit`, and the filter chips are the
              operator's choice, already said by the summary beside the list. */}
          {truncationLine(rows.length, report.counts.offered, report.counts.withheld)}
        </p>
      )}
      {stale.length > 0 && <p className="review-notice">{staleDismissalsLine(stale.length)}</p>}
      {report && <DuplicateArchivesPanel report={report} />}
      {report && <ScanFidelityNotice report={report} />}
    </>
  );

  let body: React.ReactNode;
  if (!report) {
    if (loading) {
      body = (
        <p className="review-loading" aria-busy="true">Detecting vendor bundles…</p>
      );
    } else if (error) {
      body = (
        <div className="review-error" role="alert">
          <p>{error}</p>
          <button type="button" className="review-filter" onClick={refreshNow}>
            Try again
          </button>
        </div>
      );
    } else {
      body = null;
    }
  } else if (rows.length === 0) {
    body = <p className="review-empty">No vendor bundles were detected.</p>;
  } else if (visible.length === 0) {
    // Rows exist but are hidden, and which ones changes what the queue should
    // say. Each branch keeps the toggle that is its way out on screen, so the
    // instruction always has its control.
    const reason = hiddenReason(rows);
    body = (
      <>
        <div className="review-toolbar">
          {reason !== "dismissed" && showCreatedToggle}
          {reason !== "created" && showDismissedToggle}
        </div>
        <p className="review-empty">{HIDDEN_COPY[reason]}</p>
        {HIDDEN_HINT[reason] && <p className="review-empty">{HIDDEN_HINT[reason]}</p>}
      </>
    );
  } else {
    body = (
      <>
        <BundleBulkBar
          filter={filter}
          onFilter={setFilter}
          showDismissed={showDismissed}
          showCreated={showCreated}
          onShowDismissed={setShowDismissed}
          onShowCreated={setShowCreated}
          shown={filtered.length}
          visible={visible.length}
          canContribute={canContribute}
          selected={selected}
          extractableCount={extractableSelected.length}
          enrichableCount={enrichableSelected.length}
          enrichNoneLine={enrichNoneLine}
          actionsLocked={actionsLocked}
          onSelectAll={() => setSelectedKeys(filtered.map(row => row.key))}
          onClearSelection={() => setSelectedKeys([])}
          onExtract={extractSelected}
          onEnrich={enrichSelected}
          onDismiss={dismissSelected}
          selectionCount={selectionCountLine(selected.length)}
        />
        {/* Filtered empty is a third state: the rows exist, the filter hid them.
            Say so, and give the way back instead of a dead list. */}
        {filtered.length === 0 && (
          <div className="review-toolbar">
            <p className="review-empty">No bundles match this filter.</p>
            <button type="button" className="review-filter" onClick={() => setFilter("all")}>
              Clear filters
            </button>
          </div>
        )}
        {/* `review-notice` rather than a new class: the stylesheet owns the
            queue's notice chrome, and this ticket's scope does not reach
            `index.css`. */}
        {(settling || settleTimedOut) && (
          <p role="status" aria-live="polite" className="review-notice">
            {settling ?? SETTLE_TIMEOUT_LINE}
          </p>
        )}
        <div className="review-layout">
          <BundleQueueList
            rows={filtered}
            selectedKeys={selectedKeys}
            activeKey={activeKey}
            canContribute={canContribute}
            actionsLocked={actionsLocked}
            theme={theme}
            rowRefs={rowRefs}
            lastIndexRef={lastIndexRef}
            onActivate={setActiveKey}
            onToggleSelection={toggleSelection}
            onExtract={row => openExtract(extractTargets([row]), row.key)}
            onFocusChange={inside => {
              listHadFocusRef.current = inside;
            }}
          />
          <aside
            className="review-detail"
            aria-label="Bundle details"
            // React's onFocus/onBlur are focusin/focusout, so they bubble: a
            // focus anywhere in this subtree sets the flag, which is the point.
            onFocus={() => {
              asideHadFocusRef.current = true;
            }}
            onBlur={event => {
              const next = event.relatedTarget;
              if (next instanceof Node && event.currentTarget.contains(next)) return;
              asideHadFocusRef.current = false;
            }}
          >
            <BundleDetailPanel
              row={activeRow}
              canContribute={canContribute}
              canScan={canScan}
              scan={scan}
              nameValue={
                activeRow === null ? "" : names[activeRow.key] ?? activeRow.name_suggestion
              }
              name={activeRow === null ? "" : typedName(names, activeRow)}
              shape={activeRow === null ? undefined : chosenShape[activeRow.key]}
              excluded={activeRow === null ? [] : excludedGroups[activeRow.key] ?? []}
              guidedOpen={canContribute && guidedForKey === guidedKey}
              actionsLocked={actionsLocked}
              theme={theme}
              onNameChange={value => {
                if (activeRow === null) return;
                setNames(prev => ({ ...prev, [activeRow.key]: value }));
              }}
              onChooseShape={shape => {
                if (activeRow === null) return;
                chooseShape(activeRow, shape);
              }}
              onToggleGroupExclusion={(name, include) => {
                if (activeRow === null) return;
                toggleGroupExclusion(activeRow.key, name, include);
              }}
              onOpenGuided={() => setGuidedForKey(guidedKey)}
              onDismiss={dismissActive}
              onEnrich={enrichActive}
              onExtracted={handleExtracted}
              onArranged={handleArranged}
              onArchiveCreated={handleArchiveCreated}
              onCreated={handleCreated}
              onScanChanged={onScanChanged}
              onUnauthorized={onUnauthorized}
            />
          </aside>
        </div>
      </>
    );
  }

  return (
    <ReviewQueueView
      title="Bundles to confirm"
      explanation="Folders that look like one download each: a Thingiverse README and licence, sibling docs, or a model/image/text mix. Detection writes nothing - creating a project is a separate, explicit step."
      count={bundleBadgeCount(report)}
      countTitle={describeQueueCount("bundles", bundleBadgeCount(report))}
      // The empty-queue step of the focus ladder focuses this landmark: a row
      // that vanished with nothing to replace it leaves no other home.
      rootRef={queueRootRef}
      // The big count is what still needs a decision; this line carries the
      // whole walk's totals, the way the old Settings card's aggregate did.
      summary={report === null ? undefined : headline(report.counts)}
      lastRefreshedAt={state.lastRefreshedAt}
      onRefresh={refreshNow}
      refreshing={loading || busy}
      notices={notices}
    >
      {report && error && (
        // A failed create/dismiss keeps the server's message. There is no "Try
        // again": the retry is repeating the action, not refetching.
        <div className="review-error" role="alert">
          <p>{error}</p>
        </div>
      )}
      {state.notice && (
        <p className="review-notice" role="status">
          {state.notice}
        </p>
      )}
      {body}
      {extractRequest && (
        <ArchiveExtractDialog
          targets={extractRequest.targets}
          canContribute={canContribute}
          // Close first: that restores focus to the row that opened the dialog,
          // then the settle starts from there.
          onExtracted={results => {
            closeExtract();
            handleExtracted(results);
          }}
          onClose={closeExtract}
        />
      )}
    </ReviewQueueView>
  );
}
