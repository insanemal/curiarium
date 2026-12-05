import { type ReactNode, type RefObject } from "react";

import { type Asset, type Folder } from "../../lib/api";
import type { ProjectGroupTree } from "../../lib/projectGroups";
import { type FilesScopeKind } from "../filesScope";
import Banner from "../primitives/Banner";
import Button from "../primitives/Button";
import type { VirtualRowsResult } from "../useVirtualRows";
import {
  GROUP_CARD_CAP,
  SERVER_SORT_KEYS,
  type GroupBucket,
  type MissingScanOutcome,
  type SortDir,
  type SortKey,
} from "./assetGridMeta";
import AssetListBody from "./AssetListBody";
import type { AssetRowProps } from "./AssetRow";
import ProjectContents from "./ProjectContents";
import type { ViewMode } from "./useViewMode";

type AssetGridBodyProps = {
  /** Virtualization result from the root; its refs are attached verbatim. */
  virtual: VirtualRowsResult;
  renderedRows: Asset[][];
  renderCard: (item: Asset) => React.ReactNode;
  /** The list view's row renderer; the grid never calls it. */
  renderRow: (item: Asset) => Omit<AssetRowProps, "rowIndex" | "rowRef">;
  /** Which of the two views is on screen. */
  viewMode: ViewMode;
  /** True while any card or row is selected, for `.card-grid.has-selection`. */
  hasSelection: boolean;
  /** The subfolder disclosure, mounted above the virtual grid and outside it. */
  subfolderRow?: ReactNode;
  sortKey: SortKey;
  sortDir: SortDir;
  onSort: (key: SortKey) => void;
  folderGroups: GroupBucket[];
  typeGroups: GroupBucket[];
  collapsedGroups: Set<string>;
  expandedGroups: Set<string>;
  toggleGroup: (id: string) => void;
  toggleGroupExpanded: (id: string) => void;
  isProject: boolean;
  /** The served group tree for this project, or null when none could be measured. */
  groupTree?: ProjectGroupTree | null;
  /** The project row's asset_count, for the Models heading's loaded-vs-total line. */
  projectAssetCount?: number;
  /**
   * Project mode only: which table the list view draws and how it labels a row.
   *
   * The project page mounts the SAME table as the Library, with the project's
   * column set (Name · Group · Ext · Size) and a Group cell read from the page's
   * one `attributeMembers` attribution. A second table would be a second answer
   * to "which files are in this project", which is what this screen exists to
   * avoid.
   */
  listVariant?: "library" | "project";
  groupOf?: (item: Asset) => string;
  /** The Files scope on screen, derived once by `filesScope`; the body only picks copy. */
  scopeKind: FilesScopeKind;
  /** Pinned missing-files mode; only affects the empty-state copy here. */
  missingOnly?: boolean;
  /** What the last scan said about the flag set, for the empty-state copy. */
  missingScan?: MissingScanOutcome;
  /** The missing queue's empty-state action, supplied only to a writer. */
  missingEmptyAction?: ReactNode;
  subfolders: Folder[];
  loading: boolean;
  /** Retryable first-load failure; null when the listing loaded or was never attempted. */
  error?: string | null;
  /** Re-issues the first page (the error panel's "Try again"). */
  onRetry: () => void;
  items: Asset[];
  queryRef: RefObject<string>;
  activeTags: string[];
  activeCreator: string | null;
  notInProject: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  /**
   * How many rows the active search and filters hide from this scope, or `null`
   * when the scope has no denominator we can trust (a folder, or a page that
   * may hold more rows than it loaded). The root computes it from the same
   * library totals the h1 uses, so a filtered-empty can never invent a number:
   * an exact count is printed only when the whole matching set is loaded, and
   * `null` falls back to saying the hidden rows are ones this page has not
   * loaded. It is never rendered as 0 - a filtered view that hides nothing is
   * not empty, it is a bug.
   */
  hiddenCount: number | null;
  /** Removes every narrowing in the scope: the search text, the tag and creator
   *  chips, and "not in any project". The filtered-empty's one action calls it. */
  onClearFilters: () => void;
};

/**
 * One filtered-empty block: the query in the operator's own words, how many rows
 * it hides (or that the number is unknowable), and the one control that removes
 * the narrowing. The three Files scopes use it so they cannot describe the same
 * filter three ways.
 */
function FilteredEmpty({
  dataAttribute,
  title,
  query,
  hiddenCount,
  hasMore,
  onClearFilters,
}: {
  dataAttribute: string;
  title: string;
  query: string;
  hiddenCount: number | null;
  hasMore: boolean;
  onClearFilters: () => void;
}): React.ReactElement {
  const parts: string[] = [];
  if (query !== "") parts.push(`Nothing matched “${query}”.`);
  if (hiddenCount !== null && hiddenCount > 0) {
    parts.push(
      `${hiddenCount} ${hiddenCount === 1 ? "row is" : "rows are"} hidden by the search and filters.`,
    );
  } else if (hasMore) {
    // A page that came back full may hold more matches, so the loaded window
    // cannot prove how many rows the filter hides. Say what is knowable.
    parts.push("The filter hides rows this page has not loaded.");
  } else {
    // A folder has no library-wide total to subtract from, so even the count of
    // hidden rows is not ours to know.
    parts.push("This scope's size is not known, so the hidden rows are not counted.");
  }

  return (
    <div className="text-sm opacity-70" {...{ [dataAttribute]: true }}>
      <p className="font-medium">{title}</p>
      <p>{parts.join(" ")}</p>
      <Button variant="secondary" onClick={onClearFilters}>
        Clear search and filters
      </Button>
    </div>
  );
}

/**
 * The result area: the project's five file-kind sections (its Models section
 * carrying either the served group tree or the virtualized flat grid), grouped
 * sections for the grouped sorts, or the virtualized flat grid otherwise, plus
 * the empty hints and the "Load more" control. Owns no effects and no state;
 * every value comes from the root.
 */
export default function AssetGridBody({
  virtual,
  renderedRows,
  renderCard,
  renderRow,
  viewMode,
  hasSelection,
  subfolderRow,
  sortKey,
  sortDir,
  onSort,
  folderGroups,
  typeGroups,
  collapsedGroups,
  expandedGroups,
  toggleGroup,
  toggleGroupExpanded,
  isProject,
  groupTree: _groupTree,
  projectAssetCount,
  listVariant = "library",
  groupOf,
  scopeKind,
  missingOnly,
  missingScan,
  missingEmptyAction,
  subfolders,
  loading,
  error,
  onRetry,
  items,
  queryRef,
  activeTags,
  activeCreator,
  notInProject,
  hasMore,
  loadingMore,
  loadMore,
  hiddenCount,
  onClearFilters,
}: AssetGridBodyProps) {
  // Any active filter means an empty list is an empty RESULT, never an empty
  // set: a search, tag chips, a creator or "not in any project" can all empty
  // the rows while the queue itself is not empty.
  const narrowed =
    Boolean(queryRef.current) || activeTags.length > 0 || activeCreator !== null || notInProject;

  // The scope kind is derived once by `filesScope` and handed down, so these
  // empty states cannot disagree with the breadcrumb or the drop policy. Only
  // the kind is needed here: the three Files scopes stay mutually exclusive by
  // construction, and `filesActive` keeps project and missing mode clear of
  // every Files-scope empty state below.
  const filesActive = !isProject && !missingOnly;
  const folderScope = filesActive && scopeKind === "folder";
  const unfiledScope = filesActive && scopeKind === "unfiled";
  const allFilesScope = filesActive && scopeKind === "all";
  const settled = !loading && !items.length && !error;

  // The project's five kind sections are the answer for the server-backed
  // sorts (the default): the listing is already ordered, so the page only
  // partitions it. The grouped sorts (`folder`, `type`) keep their own branch
  // below - a grouped sort is that sort's own answer, and `File type` is
  // offered in project mode's toolbar.
  const kindSections = isProject && SERVER_SORT_KEYS.includes(sortKey);

  // The virtualized flat grid. One node used twice: the Files-mode flat branch
  // and the Models section of a project, so the two can never drift.
  const flatGrid = (
    <div
      ref={virtual.setGridWrapRef}
      data-virtual-grid
      style={{ display: "flex", flexDirection: "column", gap: virtual.gap }}
    >
      {virtual.startRow > 0 && (
        <div data-virtual-spacer="top" aria-hidden="true" style={{ height: virtual.topSpacer }} />
      )}
      {renderedRows.map((row, offset) => {
        const rowIndex = virtual.startRow + offset;
        return (
          <div
            key={rowIndex}
            data-row-index={rowIndex}
            ref={virtual.setRowRef(rowIndex)}
            className={hasSelection ? "card-grid has-selection" : "card-grid"}
            // The COUNT is the virtualiser's (`colsForWidth`), the FLOOR is the
            // stylesheet's (`--mv-card-min`): both come from `CARD_BOX`, so a
            // row always fits its track and no card can be narrower than the
            // token allows.
            style={{
              gridTemplateColumns: `repeat(${virtual.cols}, minmax(var(--mv-card-min), 1fr))`,
            }}
          >
            {row.map(item => renderCard(item))}
          </div>
        );
      })}
      {virtual.endRow >= 0 && virtual.endRow < virtual.rowCount - 1 && (
        <div
          data-virtual-spacer="bottom"
          aria-hidden="true"
          style={{ height: virtual.bottomSpacer }}
        />
      )}
    </div>
  );

  // The list is the same window driven in list mode: one item per row, no gap,
  // the row's own border as the separator.
  const flatList = (
    <AssetListBody
      virtual={virtual}
      renderedRows={renderedRows}
      rowProps={renderRow}
      sortKey={sortKey}
      sortDir={sortDir}
      onSort={onSort}
      variant={listVariant}
      groupOf={groupOf}
    />
  );

  const flatView = viewMode === "list" ? flatList : flatGrid;

  return (
    <>
      {/* Pinned mode has no toolbar-sourced rows to fall back on, so the queue
          owns a first-load line: the toolbar's "Loading..." describes the
          toolbar, not the queue. */}
      {missingOnly && loading && !items.length && (
        <p className="text-sm opacity-70" data-missing-loading>Loading missing files…</p>
      )}

      {/* A failed fetch is not an empty result. It is also not a replacement
          for rows that already landed: the banner sits ABOVE the content so a
          failed refresh keeps the last good rows visible and says they are
          old, rather than turning the grid into a toast-only failure. With no
          rows it stands exactly where the empty state would be. */}
      {error && !loading && (
        <Banner
          tone="danger"
          data-grid-error="true"
          actions={
            <Button variant="secondary" onClick={onRetry}>
              Try again
            </Button>
          }
        >
          <p className="font-medium">Could not load the files</p>
          <p className="opacity-70">{error}</p>
          {items.length > 0 ? (
            <p>The rows below are the last ones we could read.</p>
          ) : null}
        </Banner>
      )}

      {/* Flag-truth when the scan status is unknown: an unknown scan is not
          evidence that nothing is missing, so the "on disk" sentence renders
          only for `clean`. A folder-scoped run is `partial`: it may clear an
          empty queue inside the folder it walked, but it never says the rest of
          the library is accounted for. The repo has already shipped two labels
          that lied about an empty list; this is not the third. */}
      {missingOnly && !loading && !items.length && !error && narrowed && (
        <div className="text-sm opacity-70" data-missing-empty-filter>
          <p className="font-medium">No missing files match this filter</p>
          <p>Clear the search and the filters to see the whole queue.</p>
        </div>
      )}
      {missingOnly && !loading && !items.length && !error && !narrowed && (
        <div className="text-sm opacity-70" data-missing-empty={missingScan ?? "unknown"}>
          <p className="font-medium">No missing files flagged</p>
          {missingScan === "clean" ? (
            <p>Every file an asset points at is on disk.</p>
          ) : missingScan === "partial" ? (
            <p>The last scan checked one folder, so files outside it were not checked. Run a whole-library scan before trusting an empty queue.</p>
          ) : missingScan === "failed" ? (
            <p>The last scan did not finish, so some missing files may not be listed yet. Run a scan again before trusting an empty queue.</p>
          ) : (
            <p>Nothing is flagged as missing yet. A scan is what finds files that disappeared, and no completed scan is known for this session.</p>
          )}
          {missingEmptyAction && <div className="mt-2">{missingEmptyAction}</div>}
        </div>
      )}

      {/* The Unfiled row exists to answer "what is still loose?": an empty pile
          is the good outcome, so say so instead of leaving the page blank. But
          an empty result is not an empty pile: any filter that matched nothing
          must not claim every asset is filed while the sidebar count disagrees. */}
      {unfiledScope && settled && !narrowed && (
        <div className="text-sm opacity-70" data-unfiled-empty>
          <p className="font-medium">Nothing unfiled</p>
          <p>Every asset is in a folder.</p>
        </div>
      )}
      {unfiledScope && settled && narrowed && (
        <FilteredEmpty
          dataAttribute="data-unfiled-empty-filter"
          title="No unfiled files match this filter"
          query={queryRef.current ?? ""}
          hiddenCount={hiddenCount}
          hasMore={hasMore}
          onClearFilters={onClearFilters}
        />
      )}

      {/* "All files" spans every folder, so an empty list there says something
          about the whole library, and only when nothing narrows it. */}
      {allFilesScope && settled && !narrowed && (
        <div className="text-sm opacity-70" data-all-files-empty>
          <p className="font-medium">The library is empty</p>
          <p>Upload to Unfiled or a folder to get started.</p>
        </div>
      )}
      {allFilesScope && settled && narrowed && (
        <FilteredEmpty
          dataAttribute="data-all-files-empty-filter"
          title="No files match this filter"
          query={queryRef.current ?? ""}
          hiddenCount={hiddenCount}
          hasMore={hasMore}
          onClearFilters={onClearFilters}
        />
      )}

      {/* A folder holding only subfolders must never look broken (#15). Applies
          to both the flat and the grouped sort modes. When a filter is what
          emptied the view, sending the user to the tiles above would be wrong
          advice, so the narrowed case gets its own line. */}
      {folderScope && settled && !narrowed && subfolders.length === 0 && (
        <div className="text-sm opacity-70" data-folder-empty>
          <p className="font-medium">Nothing in this folder yet</p>
          <p>This view lists the folder's own files. Files in its subfolders are not included.</p>
        </div>
      )}
      {folderScope && settled && !narrowed && subfolders.length > 0 && (
        <p className="text-sm opacity-70">
          No files directly in this folder — pick a subfolder above.
        </p>
      )}
      {folderScope && settled && narrowed && (
        <FilteredEmpty
          dataAttribute="data-folder-empty-filter"
          title="No files in this folder match this filter"
          query={queryRef.current ?? ""}
          hiddenCount={hiddenCount}
          hasMore={hasMore}
          onClearFilters={onClearFilters}
        />
      )}

      {/* The project is the last scope to route through the shared `narrowed`
          flag rather than its own hand-rolled predicate: that flag already
          folds the search, the tag chips, the creator and `notInProject`, so a
          creator or tag filter that empties the grid is an empty RESULT and no
          longer claims the project is empty. `notInProject` is defensive here
          because its checkbox is files-only and each grid owns its own
          `useAssetList` state, so it is always false in project mode.
          `settled` already carries `!error`, so this branch must never re-grow
          its own `&& !error` (the Mf-qzx5 failure mode) or a failed fetch would
          paint an empty project over the error panel. */}
      {isProject && settled && !narrowed && (
        <p className="text-sm opacity-70" data-project-empty>
          This project has no files yet.
        </p>
      )}
      {isProject && settled && narrowed && (
        <div className="text-sm opacity-70" data-project-empty-filter>
          <p className="font-medium">No files in this project match this filter</p>
          <p>Clear the search and the filters to see the whole project.</p>
        </div>
      )}

      {subfolderRow}

      {/* The project page's list view IS the table: it lists every member, so the
          five kind sections (and the grouped sorts) are the GRID view's answer.
          The Library is untouched: its grouped sorts still render their
          disclosures whichever view is on. */}
      {!(listVariant === "project" && viewMode === "list") && kindSections ? (
        <ProjectContents
          members={items}
          modelsGrid={flatView}
          renderCard={renderCard}
          hasMore={hasMore}
          projectAssetCount={projectAssetCount ?? 0}
        />
      ) : !(listVariant === "project" && viewMode === "list") &&
        ["folder", "type"].includes(sortKey) ? (
        <div className="space-y-4">
          {(sortKey === "folder" ? folderGroups : typeGroups).map(group => {
            const collapsed = collapsedGroups.has(group.id);
            const expanded = expandedGroups.has(group.id);
            const visibleItems = expanded
              ? group.items
              : group.items.slice(0, GROUP_CARD_CAP);
            return (
              <div
                key={group.id}
                className="rounded-lg border border-panel bg-panel-soft"
              >
                <button
                  className="w-full flex items-center justify-between px-4 py-3 text-left"
                  onClick={() => toggleGroup(group.id)}
                >
                  <div>
                    <div className="font-medium">{group.title}</div>
                    <div className="text-xs opacity-70">{group.items.length} item{group.items.length === 1 ? "" : "s"}</div>
                  </div>
                  <span className="text-sm opacity-70">{collapsed ? "Show" : "Hide"}</span>
                </button>
                {!collapsed && (
                  <div className="px-4 pb-4 overflow-x-auto">
                    <div className="flex gap-4 min-h-[280px]">
                      {visibleItems.map(it => (
                        <div key={it.id} className="min-w-[260px] max-w-[320px]">
                          {renderCard(it)}
                        </div>
                      ))}
                      {group.items.length > GROUP_CARD_CAP && (
                        <div className="min-w-[140px] shrink-0 flex items-center justify-center">
                          <button
                            type="button"
                            className="px-3 py-2 rounded-md border border-panel-strong text-sm"
                            onClick={() => toggleGroupExpanded(group.id)}
                          >
                            {expanded ? "Show fewer" : `Show all ${group.items.length}`}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        flatView
      )}
      {hasMore && (
        <div className="flex justify-center pt-2">
          <button
            className="px-4 py-2 rounded-md border border-panel-strong text-sm disabled:opacity-60"
            onClick={loadMore}
            disabled={loadingMore}
          >
            {loadingMore ? "Loading..." : "Load more"}
          </button>
        </div>
      )}
    </>
  );
}
