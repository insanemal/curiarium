import {
  ArrowDown,
  ArrowUp,
  LayoutGrid,
  List,
  Plus,
  Tag as TagIcon,
  Users,
  type LucideProps,
} from "lucide-react";
import { useEffect, type ReactElement, type ReactNode } from "react";

import { colorForTag } from "../tagColors";
import Chip from "../primitives/Chip";
import IconButton from "../primitives/IconButton";
import SearchField from "../primitives/SearchField";
import Segmented from "../primitives/Segmented";
import Select from "../primitives/Select";
import type { SortDir, SortKey } from "./assetGridMeta";
import type { ViewMode } from "./useViewMode";

type Props = {
  /** What the search covers, for the placeholder: "Search All files". */
  scopeLabel: string;
  loading: boolean;
  sortKey: SortKey;
  setSortKey: (key: SortKey) => void;
  /**
   * Whether the `Folder` sort is offered. A project listing has no folders to
   * group by - membership IS its scope - so the option is absent there, exactly
   * as it was before the toolbar was rebuilt.
   */
  allowFolderSort?: boolean;
  sortDir: SortDir;
  setSortDir: (dir: SortDir) => void;
  allTags: string[];
  activeTags: string[];
  toggleTag: (tag: string) => void;
  creators: string[];
  activeCreator: string | null;
  setActiveCreator: (creator: string | null) => void;
  notInProject: boolean;
  onToggleNotInProject: (next: boolean) => void;
  /**
   * Files mode only. A project listing is already scoped by membership (and
   * `useAssetList` drops `not_in_project` there), so a chip that lights up and
   * changes nothing is withheld rather than shown.
   */
  showNotInProject?: boolean;
  /** Clears the tag and creator filters together, with one refetch. */
  onReset: () => void;
  onQueryChange: (query: string) => void;
  onSearch: (query: string) => void;
  /**
   * The query the listing is actually filtered by. The search box stays MOUNTED
   * while the selection bar is up (both rows live in one grid cell so the swap can
   * cross-fade), so the draft the operator typed survives the bar by itself - the
   * prop is what seeds the field when the toolbar first renders, and callers still
   * pass it. It is a `defaultValue`, so it is read at each mount and never fights
   * the operator's typing.
   */
  initialQuery?: string;
  /** How many loaded rows this page covers, and the library total. */
  rangeStart: number;
  rangeEnd: number;
  total: number | null;
  viewMode: ViewMode;
  onViewMode: (mode: ViewMode) => void;
  /**
   * The selection bar, or `null`/`undefined`. When it is present it takes the
   * sticky slot from the filter row: both surfaces are mounted in ONE grid cell
   * and cross-fade over 160ms, at the same 40px height, with only the live one
   * reachable (`inert` + `aria-hidden`).
   */
  selectionBar: ReactNode;
  /** Tag/creator panels only exist once the operator asks for them. */
  showTagFilter: boolean;
  showCreatorFilter: boolean;
  onShowTagFilter: (next: boolean) => void;
  onShowCreatorFilter: (next: boolean) => void;
};

/** The `/` shortcut's target. One search field per page, so a fixed id is honest. */
export const LIBRARY_SEARCH_ID = "library-search";

/**
 * The two states of a toolbar surface that is mounted but not showing.
 *
 * `inert` is the spec attribute that takes a subtree out of the tab order, out of
 * hit-testing and out of the accessibility tree's interactive surface; React 18's
 * DOM types do not know it yet, so it is written as the EMPTY STRING - a
 * spec-valid empty attribute - and never as `true`, which React 18 would warn
 * about as a non-boolean attribute on a DOM element. `aria-hidden` says the same
 * thing to assistive tech, and `queryByRole` honours it, which is how the tests
 * can say the filters are unreachable while the bar is up.
 */
type ToolbarSurfaceA11y = { inert?: ""; "aria-hidden"?: true };

const HIDDEN_SURFACE: ToolbarSurfaceA11y = { inert: "", "aria-hidden": true };
const SHOWN_SURFACE: ToolbarSurfaceA11y = {};

/**
 * `Segmented`'s icon slot is typed narrowly (`aria-hidden?: boolean | "true"`)
 * and a lucide icon accepts the wider `Booleanish`. Adapting here, once, keeps
 * the cast out of the call site and keeps the segment's options honest.
 */
type SegmentIconProps = { className?: string; "aria-hidden"?: boolean | "true" };

function GridIcon(props: SegmentIconProps) {
  return <LayoutGrid {...(props as LucideProps)} />;
}

function ListIcon(props: SegmentIconProps) {
  return <List {...(props as LucideProps)} />;
}

const SORT_KEYS: { value: SortKey; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "size", label: "Size" },
  { value: "creator", label: "Creator" },
  { value: "type", label: "File type" },
  { value: "folder", label: "Folder" },
];

/** "1–24 of 4,014", or an en dash where a number is not known. */
function rangeSummary(rangeStart: number, rangeEnd: number, total: number | null): string {
  if (total === null) return "\u2013";
  if (total === 0) return "0 of 0";
  return `${rangeStart}\u2013${rangeEnd} of ${total}`;
}

/**
 * The Library's one sticky row: the filters, and the selection bar that takes
 * their place.
 *
 * Three things the row it replaces got wrong, all of which the design fixes
 * here. It stacked the search, a sort label, a sort select, an asc/desc button,
 * a creator select and a checkbox across two wrapping lines and then grew a
 * third when tags were active. It carried the Add files and Scan buttons, which
 * belong to the scope rather than to the filter set and now live in the page
 * head. And it never said how many rows were on screen.
 *
 * The two rows swap by CROSS-FADE (§7 row 5): both are always mounted in one
 * grid cell, so the swap cannot move the grid, and the inactive one is `inert`.
 *
 * The search field keeps its own draft text in a module-level child so typing
 * does not re-render the grid, and the `/` shortcut is a real listener rather
 * than a decorative `<kbd>`: a hint that does nothing is a lie.
 */
export default function LibraryToolbar({
  scopeLabel,
  loading,
  sortKey,
  setSortKey,
  allowFolderSort = true,
  sortDir,
  setSortDir,
  allTags,
  activeTags,
  toggleTag,
  creators,
  activeCreator,
  setActiveCreator,
  notInProject,
  onToggleNotInProject,
  showNotInProject = true,
  onReset,
  onQueryChange,
  onSearch,
  initialQuery = "",
  rangeStart,
  rangeEnd,
  total,
  viewMode,
  onViewMode,
  selectionBar,
  showTagFilter,
  showCreatorFilter,
  onShowTagFilter,
  onShowCreatorFilter,
}: Props): ReactElement {
  // The one keyboard shortcut the design promises. It is skipped while a text
  // control has focus, so `/` stays literally typable in the search box, a
  // dialog field or a rename input.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)
      ) {
        return;
      }
      const field = document.getElementById(LIBRARY_SEARCH_ID);
      if (!(field instanceof HTMLInputElement)) return;
      event.preventDefault();
      field.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const hasFilter = activeTags.length > 0 || activeCreator !== null;
  // A selection bar is PRESENT, not "the toolbar is gone": both rows stay mounted
  // and cross-fade, so this is the only thing that decides which one is live.
  const selecting = selectionBar !== null && selectionBar !== undefined;

  return (
    <div className="sticky-bar" data-library-toolbar>
      {/* Both surfaces share one grid cell (`.toolbar-stack` in `index.css`), so
          the swap is a 160ms opacity cross-fade of the SAME 40px row instead of
          the row being torn down and rebuilt. The surface that is not showing
          stays mounted - that is what lets the fade run in either direction - so
          it has to stop being a tab stop and stop being read out: `inert` plus
          `aria-hidden`. */}
      <div className="toolbar-stack">
        <div
          className="toolbar toolbar-surface"
          data-surface="toolbar"
          data-active={selecting ? "false" : "true"}
          {...(selecting ? HIDDEN_SURFACE : SHOWN_SURFACE)}
        >
          {/* The `/` hint sits BESIDE the label, never inside it: `SearchField`
              renders a `kbdHint` within its `<label>`, which would make the
              field's accessible name "Search /" and read the shortcut out as
              part of the control's name. Beside it the name is exactly
              "Search", and the hint is still visible where the design puts it. */}
          <span className="toolbar-search">
            <SearchField
              id={LIBRARY_SEARCH_ID}
              label="Search"
              placeholder={`Search ${scopeLabel} — names, filenames, notes`}
              defaultValue={initialQuery}
              onChange={event => onQueryChange(event.target.value)}
              onKeyDown={event => {
                if (event.key === "Enter") onSearch(event.currentTarget.value);
              }}
            />
            <kbd className="kbd" aria-hidden="true">
              /
            </kbd>
          </span>
          {loading && <span className="summary">Loading…</span>}
          {/* One sort control: the setting's name lives inside the box, which is
              what stops the "Sort" label floating between three controls. */}
          <Select
            label="Sort"
            value={sortKey}
            onChange={event => setSortKey(event.target.value as SortKey)}
          >
            {SORT_KEYS.filter(option => allowFolderSort || option.value !== "folder").map(option => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <IconButton
            aria-label={sortDir === "asc" ? "Sort descending" : "Sort ascending"}
            title={sortDir === "asc" ? "Sort descending" : "Sort ascending"}
            variant="secondary"
            onClick={() => setSortDir(sortDir === "asc" ? "desc" : "asc")}
          >
            {sortDir === "asc" ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
          </IconButton>
          <Chip on={showTagFilter} onClick={() => onShowTagFilter(!showTagFilter)}>
            <Plus aria-hidden="true" />
            Tag
          </Chip>
          {creators.length > 0 && (
            <Chip on={showCreatorFilter} onClick={() => onShowCreatorFilter(!showCreatorFilter)}>
              <Users aria-hidden="true" />
              Creator
            </Chip>
          )}
          {showNotInProject && (
            <Chip on={notInProject} onClick={() => onToggleNotInProject(!notInProject)}>
              <TagIcon aria-hidden="true" />
              Not in any project
            </Chip>
          )}
          {hasFilter && (
            <button type="button" className="chip" onClick={onReset}>
              Reset
            </button>
          )}
          <span className="grow" />
          <span className="summary num" data-range-summary>
            {rangeSummary(rangeStart, rangeEnd, total)}
          </span>
          <Segmented
            aria-label="View"
            value={viewMode}
            onChange={id => onViewMode(id as ViewMode)}
            options={[
              { id: "grid", label: "Grid", icon: GridIcon },
              { id: "list", label: "List", icon: ListIcon },
            ]}
          />
        </div>

        {/* Always mounted, even with nothing selected: an empty surface fades
            against the toolbar on the way out. It carries no props of its own, so
            a bar that is unmounted and re-created cannot leave a stale one in
            place, and the revealed filter panels below stay outside the stack. */}
        <div
          className="toolbar-surface"
          data-surface="selection"
          data-active={selecting ? "true" : "false"}
          {...(selecting ? SHOWN_SURFACE : HIDDEN_SURFACE)}
        >
          {selectionBar}
        </div>
      </div>

      {/* The revealed filter panels sit UNDER the row, never inside it, so
          turning one on cannot reflow the controls the operator is aiming at. */}
      {selectionBar === null && showTagFilter && allTags.length > 0 && (
        <div className="toolbar" data-tag-filter>
          {allTags.map(tag => {
            const active = activeTags.includes(tag);
            const colors = colorForTag(tag);
            return (
              <Chip key={tag} on={active} onClick={() => toggleTag(tag)}>
                <span
                  aria-hidden="true"
                  className="tag-swatch"
                  style={{ backgroundColor: colors.border }}
                />
                {tag}
              </Chip>
            );
          })}
        </div>
      )}
      {selectionBar === null && showCreatorFilter && creators.length > 0 && (
        <div className="toolbar" data-creator-filter>
          <Select
            label="Creator"
            value={activeCreator ?? ""}
            onChange={event => setActiveCreator(event.target.value || null)}
          >
            <option value="">All creators</option>
            {creators.map(creator => (
              <option key={creator} value={creator}>
                {creator}
              </option>
            ))}
          </Select>
        </div>
      )}
    </div>
  );
}
