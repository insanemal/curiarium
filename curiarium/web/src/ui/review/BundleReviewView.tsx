import React from "react";

import { ENRICH_MAX_KEYS, type BundleDetectItem } from "../../lib/api/bundles";
import type { ArchiveExtractResult } from "../../lib/api/imports";
import type { ResolvedTheme } from "../../lib/settings";
import ArchiveExtractDialog, { type ExtractTarget } from "../archive/ArchiveExtractDialog";
import BundleBulkBar from "./BundleBulkBar";
import BundleDetailPanel from "./BundleDetailPanel";
import BundleFilterBar from "./BundleFilterBar";
import { DuplicateArchivesPanel, duplicatesLinkLabel } from "./BundleQueueChrome";
import BundleQueueList from "./BundleQueueList";
import {
  activeShape,
  bulkEnrichNoneLine,
  canOfferEnrich,
  extractPathFor,
  importMatches,
  importShapes,
  isArchiveOnly,
  isEnactable,
  typedName,
} from "./bundleRows";
import {
  SETTLE_TIMEOUT_LINE,
  detectedLine,
  enrichActionLabel,
  selectionCountLine,
  settlingLine,
  coverageLine,
  NEVER_MEASURED_LINE,
  staleDismissalsLine,
  truncationLine,
} from "./bundleQueueCopy";
import {
  matchesConfidence,
  matchesQuery,
  rowsInSegment,
  segmentCounts,
  summaryFromRows,
  type ConfidenceFilter,
  type SegmentId,
} from "./bundleSegments";
import ReviewQueueView from "./ReviewQueueView";
import ScanFidelityNotice, { refusedLinkLabel } from "./ScanFidelityNotice";
import type { BundleDetectState } from "./useBundleDetect";
import type { LibraryScanState } from "./useLibraryScan";
import { describeQueueCount } from "./useReviewCounts";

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
  /** The app shell's scroll container, so the queue's table virtualises against
   *  the element that actually scrolls. */
  scrollElementRef?: React.RefObject<HTMLElement | null>;
};

/** Which of the meta line's two disclosure bodies is open. */
type OpenDisclosure = "duplicates" | "refused" | null;

/**
 * The bundle queue: one table on the left, the active row's inspector on the
 * right, and ONE kind of write.
 *
 * Nothing here creates a project directly any more. A create is the shared
 * operation surface, planned on press and submitted from the review, so this
 * container only holds the queue's own state: which segment and filter the
 * operator chose, what is selected, which row is active, and the per-row drafts
 * an operator has typed.
 *
 * The counts are computed ONCE here, from `report.bundles`, and every number the
 * screen prints - the header count, the segment bar, the rows - reads that one
 * answer. That is what kills the "186 found" vs "Showing 33 of 33" pair.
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
  scrollElementRef,
}: Props) {
  const { report, loading, busy, error, refresh } = state;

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

  const [segment, setSegment] = React.useState<SegmentId>("awaiting");
  const [confidence, setConfidence] = React.useState<ConfidenceFilter>("any");
  const [query, setQuery] = React.useState("");
  const [open, setOpen] = React.useState<OpenDisclosure>(null);
  // Escape puts the caret back on the link it shut, so each meta-line link keeps
  // a ref of its own: a disclosure is reopened from where the operator left it.
  const duplicatesLinkRef = React.useRef<HTMLButtonElement | null>(null);
  const refusedLinkRef = React.useRef<HTMLButtonElement | null>(null);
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
  // One dialog serves every extraction door (the status badge, Enter on a
  // zip-only row, the bulk bar). `returnKey` is the row to put focus back on when
  // it closes, so a keyboard user who pressed Enter is not dropped on <body>.
  const [extractRequest, setExtractRequest] = React.useState<{
    targets: ExtractTarget[];
    returnKey: string | null;
  } | null>(null);
  const [settling, setSettling] = React.useState<string | null>(null);
  const [settleTimedOut, setSettleTimedOut] = React.useState(false);

  // One gate on every MUTATING door in the queue: the three bulk doors, the
  // inspector's create/dismiss/enrich, that pane's own extract action, the
  // status badge and Enter on a zip-only row. The controls it leaves alone
  // cannot race a run: the segments and filters, Refresh, the header's
  // select-all and the typed-name and group-include inputs.
  const actionsLocked = busy;
  const rowRefs = React.useRef(new Map<string, HTMLElement>());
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
  // an emptied queue renders no table row.
  const queueRootRef = React.useRef<HTMLElement | null>(null);

  // Escape closes whichever disclosure is open and hands the caret back to its
  // link. The listener is on `document`, not on the meta line, because the body a
  // link expands renders in the queue body, OUTSIDE the meta slot: a keydown in
  // that panel (on its own "Copy report" button) would never bubble to a handler
  // mounted on the links. Capture phase, so a control in the panel cannot keep
  // the key from reaching the document; and the listener exists only while a body
  // is open, so an Escape pressed anywhere else is left alone.
  React.useEffect(() => {
    if (open === null) return;
    function handleEscape(event: globalThis.KeyboardEvent): void {
      if (event.key !== "Escape") return;
      event.preventDefault();
      const link =
        open === "duplicates" ? duplicatesLinkRef.current : refusedLinkRef.current;
      // Close and restore in one step: the link is never unmounted with the
      // panel, so focus lands on it before the removed button could drop the
      // caret on <body>.
      setOpen(null);
      link?.focus();
    }
    document.addEventListener("keydown", handleEscape, true);
    return () => document.removeEventListener("keydown", handleEscape, true);
  }, [open]);

  const rows = React.useMemo(() => report?.bundles ?? [], [report]);
  // The one count, from the rows the list actually shows. `awaiting` is the
  // header's number and the tab badge's number, and the seven segments partition
  // `all`.
  const counts = React.useMemo(() => segmentCounts(rows), [rows]);
  const visible = React.useMemo(
    () =>
      rowsInSegment(rows, segment).filter(
        row => matchesConfidence(row, confidence) && matchesQuery(row, query),
      ),
    [rows, segment, confidence, query],
  );
  // Selection is explicit and survives a segment change: a row stays selected
  // when the operator looks at another segment.
  const selected = rows.filter(row => selectedKeys.includes(row.key));
  const extractableSelected = selected.filter(isArchiveOnly);
  // The bulk count, the bulk disabled state and the inspector's door are one
  // predicate: `canOfferEnrich` is the single answer to "would this row be sent",
  // so a row the bar counts is a row the inspector offers, and neither drifts.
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
  const activeRow = visible.find(row => row.key === activeKey) ?? null;
  const activeShapeName = activeRow ? activeShape(activeRow, chosenShape[activeRow.key]) : "";
  // The row-and-shape identity the guided panel is opened under.
  const guidedKey = activeRow === null ? "" : `${activeRow.key}/${activeShapeName}`;

  const allVisibleSelected =
    visible.length > 0 && visible.every(row => selectedKeys.includes(row.key));
  const someVisibleSelected = visible.some(row => selectedKeys.includes(row.key));
  const selectAll = {
    checked: allVisibleSelected,
    indeterminate: !allVisibleSelected && someVisibleSelected,
    onChange: () => {
      if (allVisibleSelected) {
        const shown = new Set(visible.map(row => row.key));
        setSelectedKeys(previous => previous.filter(key => !shown.has(key)));
        return;
      }
      setSelectedKeys(previous => [
        ...previous,
        ...visible.filter(row => !previous.includes(row.key)).map(row => row.key),
      ]);
    },
  };

  // The active key, not an index: a refetch reorders rows and an index would
  // silently point at a different bundle after every mutation.
  React.useEffect(() => {
    const restoreFocus = listHadFocusRef.current || asideHadFocusRef.current;
    if (visible.length === 0) {
      if (activeKey !== null) setActiveKey(null);
      // Neither the table nor the aside renders a row here, so the queue's own
      // region is the only honest home. Both flags are consumed: a later segment
      // change that empties the list must not have its caret stolen by a flag
      // left standing.
      if (restoreFocus) {
        asideHadFocusRef.current = false;
        listHadFocusRef.current = false;
        queueRootRef.current?.focus();
      }
      return;
    }
    const index = visible.findIndex(row => row.key === activeKey);
    if (index >= 0) {
      lastIndexRef.current = index;
      return;
    }
    const nextIndex = Math.min(lastIndexRef.current, visible.length - 1);
    const nextKey = visible[nextIndex].key;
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
  }, [visible, activeKey]);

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

  // The dialog's settle: `afterExtract` waits for the library walk to register
  // the extracted files and then refetches. The hook owns the refetch, so this
  // view never calls `refresh` for it.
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

  const notices = (
    <>
      {report?.truncated && (
        <p className="review-notice">
          {/* The report's own array, not the filtered view: the shortfall this
              sentence names is the server's `limit`, and the segment bar is the
              operator's choice, already said by the counts beside it. */}
          {truncationLine(rows.length, report.counts.offered, report.counts.withheld)}
        </p>
      )}
      {stale.length > 0 && <p className="review-notice">{staleDismissalsLine(stale.length)}</p>}
      {report?.never_measured && (
        <p className="review-notice review-never-measured" role="status">{NEVER_MEASURED_LINE}</p>
      )}
      {coverageLine(report?.coverage) && (
        <p className="review-notice review-coverage">{coverageLine(report?.coverage)}</p>
      )}
      {canContribute && (report?.never_measured || (report?.coverage?.not_yet_visited ?? 0) > 0) && (
        <p className="review-notice">
          <button type="button" className="review-refresh" onClick={() => void state.measure?.()}>
            Measure this scope
          </button>
        </p>
      )}
    </>
  );

  const hasDuplicates = (report?.duplicates?.length ?? 0) > 0;
  const hasRefusals = (report?.refused?.length ?? 0) > 0;
  const meta =
    report === null ? undefined : (
      <>
        <span className="review-detected num">
          {detectedLine({ at: state.lastRefreshedAt, ...summaryFromRows(rows) })}
        </span>
        {hasDuplicates && (
          <>
            {" \u00b7 "}
            <button
              ref={duplicatesLinkRef}
              type="button"
              className="review-meta-link"
              aria-expanded={open === "duplicates"}
              onClick={() => setOpen(open === "duplicates" ? null : "duplicates")}
            >
              {duplicatesLinkLabel(report)}
            </button>
          </>
        )}
        {hasRefusals && (
          <>
            {" \u00b7 "}
            <button
              ref={refusedLinkRef}
              type="button"
              className="review-meta-link"
              aria-expanded={open === "refused"}
              onClick={() => setOpen(open === "refused" ? null : "refused")}
            >
              {refusedLinkLabel(report)}
            </button>
          </>
        )}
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
  } else {
    const filteredEmpty = visible.length === 0;
    const emptyLine =
      segment !== "all" && confidence === "any" && query === ""
        ? "No bundles in this segment."
        : "No bundles match this filter.";
    body = (
      <>
        {report && <DuplicateArchivesPanel report={report} open={open === "duplicates"} />}
        {report && <ScanFidelityNotice report={report} open={open === "refused"} />}
        <BundleFilterBar
          segment={segment}
          onSegment={setSegment}
          counts={counts}
          confidence={confidence}
          onConfidence={setConfidence}
          query={query}
          onQuery={setQuery}
        />
        {/* The bar renders nothing without a selection, so it sits here rather
            than behind a capability check. */}
        <BundleBulkBar
          canContribute={canContribute}
          selected={selected}
          extractableCount={extractableSelected.length}
          enrichableCount={enrichableSelected.length}
          enrichNoneLine={enrichNoneLine}
          actionsLocked={actionsLocked}
          onClearSelection={() => setSelectedKeys([])}
          onExtract={extractSelected}
          onEnrich={enrichSelected}
          onDismiss={dismissSelected}
          selectionCount={selectionCountLine(selected.length)}
        />
        {/* `review-notice` rather than a new class: the stylesheet owns the
            queue's notice chrome. */}
        {(settling || settleTimedOut) && (
          <p role="status" aria-live="polite" className="review-notice">
            {settling ?? SETTLE_TIMEOUT_LINE}
          </p>
        )}
        {filteredEmpty ? (
          <div className="review-toolbar">
            <p className="review-empty">{emptyLine}</p>
            <button
              type="button"
              className="review-filter"
              onClick={() => {
                setSegment("all");
                setConfidence("any");
                setQuery("");
              }}
            >
              Show all bundles
            </button>
          </div>
        ) : (
          <div className="review-layout">
            <BundleQueueList
              rows={visible}
              scrollElementRef={scrollElementRef}
              selectedKeys={selectedKeys}
              activeKey={activeKey}
              canContribute={canContribute}
              actionsLocked={actionsLocked}
              theme={theme}
              rowRefs={rowRefs}
              lastIndexRef={lastIndexRef}
              selectAll={selectAll}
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
                position={
                  activeRow === null
                    ? 0
                    : visible.findIndex(row => row.key === activeRow.key) + 1
                }
                total={visible.length}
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
                onArranged={handleArranged}
                onArchiveCreated={handleArchiveCreated}
                onCreated={handleCreated}
                onScanChanged={onScanChanged}
                onUnauthorized={onUnauthorized}
              />
            </aside>
          </div>
        )}
      </>
    );
  }

  // A count is known only once a report answered and the walk did not truncate:
  // `counts` derives from `report?.bundles ?? []`, so an absent report would
  // otherwise hand the header a zero it cannot have.
  const awaitingCount = report === null || report.truncated ? null : counts.awaiting;
  // The same flag the tab uses, so the two cannot disagree about a running walk.
  const countPending = report === null && loading;

  return (
    <ReviewQueueView
      title="Bundles to confirm"
      explanation="Folders and archives that look like one download each. Nothing changes until you create or dismiss."
      count={awaitingCount}
      countSuffix="awaiting"
      countTitle={describeQueueCount("bundles", awaitingCount)}
      countPending={countPending}
      refreshLabel="Detect again"
      meta={meta}
      // The empty-queue step of the focus ladder focuses this landmark: a row
      // that vanished with nothing to replace it leaves no other home.
      rootRef={queueRootRef}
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
